"""Compact (~5M parameter) encoder-only Chessformer for analysis-first game review.

64 board squares are tokens. Elo conditioning is injected through token conditioning
plus AdaLN modulation in every transformer block. Attention logits receive a learned
2D relative board-geometry bias (rank/file/diagonal/knight offsets all live in the
15x15 displacement table). Four heads are produced in one forward pass:

    wdl_logits          [B, 3]        objective [Win, Draw, Loss] (STOCKFISH distilled, STM POV)
    policy_fromto_logits[B, 64*64]    human move policy over from->to squares
    policy_promo_logits [B, 64, 4]    promotion class logits (q, r, b, n)
    blunder_logit       [B]           probability the STM blunders >= 0.15 EP (sigmoid)
    concepts            [B, 6]        [Material, King Safety, Piece Activity,
                                       Pawn Structure, Space, Initiative] (sigmoid, STM POV)
"""

from __future__ import annotations

import math
from dataclasses import asdict, dataclass

import torch
import torch.nn as nn
import torch.nn.functional as F

from .encoding import (
    N_CONCEPTS,
    N_FEATURE_CHANNELS,
    N_REL_BUCKETS,
    N_SQUARES,
    NUM_ELO_BUCKETS,
    make_rel_buckets,
)


@dataclass
class ChessformerConfig:
    d_model: int = 256
    n_heads: int = 8
    n_layers: int = 6
    d_ff: int = 448
    n_feature_channels: int = N_FEATURE_CHANNELS
    num_elo_buckets: int = NUM_ELO_BUCKETS
    elo_dim: int = 64
    n_concepts: int = N_CONCEPTS
    dropout: float = 0.0

    def to_dict(self) -> dict:
        return asdict(self)


class AdaLN(nn.Module):
    """LayerNorm without affine params, modulated by the skill-conditioning vector."""

    def __init__(self, d_model: int, cond_dim: int):
        super().__init__()
        self.norm = nn.LayerNorm(d_model, elementwise_affine=False)
        self.proj = nn.Linear(cond_dim, 2 * d_model)
        nn.init.zeros_(self.proj.weight)
        nn.init.zeros_(self.proj.bias)

    def forward(self, x: torch.Tensor, cond: torch.Tensor) -> torch.Tensor:
        scale, shift = self.proj(cond).unsqueeze(1).chunk(2, dim=-1)
        return self.norm(x) * (1.0 + scale) + shift


class RelativeBiasSelfAttention(nn.Module):
    def __init__(self, d_model: int, n_heads: int):
        super().__init__()
        assert d_model % n_heads == 0
        self.d_model = d_model
        self.n_heads = n_heads
        self.d_head = d_model // n_heads
        self.scale = 1.0 / math.sqrt(self.d_head)
        self.qkv = nn.Linear(d_model, 3 * d_model)
        self.out = nn.Linear(d_model, d_model)
        self.rel_bias = nn.Parameter(torch.zeros(N_REL_BUCKETS, n_heads))
        self.register_buffer(
            "rel_bucket", torch.from_numpy(make_rel_buckets()), persistent=False
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        b, t, d = x.shape
        h, dh = self.n_heads, self.d_head
        qkv = self.qkv(x).reshape(b, t, 3, h, dh).permute(2, 0, 3, 1, 4)
        q, k, v = qkv[0], qkv[1], qkv[2]  # [B, H, T, dh]
        logits = torch.matmul(q, k.transpose(-2, -1)) * self.scale  # [B, H, T, T]
        # [T, T, H] -> [H, T, T] relative board-geometry bias per head
        bias = F.embedding(self.rel_bucket, self.rel_bias).permute(2, 0, 1)  # [H, T, T]
        logits = logits + bias.unsqueeze(0)
        attn = torch.softmax(logits, dim=-1)
        out = torch.matmul(attn, v).transpose(1, 2).reshape(b, t, d)
        return self.out(out)


class TransformerBlock(nn.Module):
    def __init__(self, d_model: int, n_heads: int, d_ff: int, dropout: float = 0.0):
        super().__init__()
        self.norm1 = AdaLN(d_model, d_model)
        self.attn = RelativeBiasSelfAttention(d_model, n_heads)
        self.norm2 = AdaLN(d_model, d_model)
        self.mlp = nn.Sequential(
            nn.Linear(d_model, d_ff),
            nn.GELU(),
            nn.Dropout(dropout),
            nn.Linear(d_ff, d_model),
            nn.Dropout(dropout),
        )

    def forward(self, x: torch.Tensor, cond: torch.Tensor) -> torch.Tensor:
        x = x + self.attn(self.norm1(x, cond))
        x = x + self.mlp(self.norm2(x, cond))
        return x


class ConceptHead(nn.Module):
    """6 learned concept queries cross-attend to the 64 board tokens -> 6 sigmoid scores."""

    def __init__(self, d_model: int, n_concepts: int):
        super().__init__()
        self.queries = nn.Parameter(torch.randn(n_concepts, d_model) * 0.02)
        self.q_proj = nn.Linear(d_model, d_model, bias=False)
        self.k_proj = nn.Linear(d_model, d_model, bias=False)
        self.v_proj = nn.Linear(d_model, d_model, bias=False)
        self.out_proj = nn.Linear(d_model, 1)
        self.bias = nn.Parameter(torch.zeros(n_concepts))
        self.scale = 1.0 / math.sqrt(d_model)

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        b = x.shape[0]
        q = self.q_proj(self.queries).unsqueeze(0)  # [1, K, D]
        k = self.k_proj(x)  # [B, T, D]
        v = self.v_proj(x)  # [B, T, D]
        scores = torch.matmul(q, k.transpose(1, 2)) * self.scale  # [B, K, T]
        weights = torch.softmax(scores, dim=-1)
        ctx = torch.matmul(weights, v)  # [B, K, D]
        logits = self.out_proj(ctx).squeeze(-1) + self.bias.unsqueeze(0)
        return torch.sigmoid(logits)  # [B, K]


class Chessformer(nn.Module):
    def __init__(self, cfg: ChessformerConfig | None = None):
        super().__init__()
        cfg = cfg or ChessformerConfig()
        self.cfg = cfg
        d = cfg.d_model

        self.token_in = nn.Linear(cfg.n_feature_channels, d)

        self.self_elo_emb = nn.Embedding(cfg.num_elo_buckets, cfg.elo_dim)
        self.oppo_elo_emb = nn.Embedding(cfg.num_elo_buckets, cfg.elo_dim)
        self.skill_proj = nn.Sequential(
            nn.Linear(2 * cfg.elo_dim, d),
            nn.GELU(),
            nn.Linear(d, d),
        )

        self.blocks = nn.ModuleList(
            [
                TransformerBlock(d, cfg.n_heads, cfg.d_ff, cfg.dropout)
                for _ in range(cfg.n_layers)
            ]
        )
        self.final_norm = AdaLN(d, d)

        # Policy head: source-destination factorization over 64 x 64 + promotion class.
        self.policy_from = nn.Linear(d, d)
        self.policy_to = nn.Linear(d, d)
        self.policy_promo = nn.Linear(d, 4)
        self.policy_scale = 1.0 / math.sqrt(d)

        # Global analysis heads.
        self.pool_mlp = nn.Sequential(nn.Linear(3 * d, d), nn.GELU())
        self.wdl_head = nn.Linear(d, 3)
        self.blunder_head = nn.Linear(d, 1)

        # 6-concept bottleneck head.
        self.concepts = ConceptHead(d, cfg.n_concepts)

    def forward(
        self,
        board_feat: torch.Tensor,
        self_elo: torch.Tensor,
        oppo_elo: torch.Tensor,
    ) -> dict[str, torch.Tensor]:
        """board_feat [B,64,28]; self_elo/oppo_elo int64 bucket indices [B]."""
        cond = self.skill_proj(
            torch.cat([self.self_elo_emb(self_elo), self.oppo_elo_emb(oppo_elo)], dim=-1)
        )  # [B, D]
        x = self.token_in(board_feat) + cond.unsqueeze(1)  # token conditioning
        for block in self.blocks:
            x = block(x, cond)
        x = self.final_norm(x, cond)  # [B, 64, D]

        p_from = self.policy_from(x)  # [B, 64, D]
        p_to = self.policy_to(x)  # [B, 64, D]
        fromto_logits = torch.matmul(p_from, p_to.transpose(1, 2)) * self.policy_scale
        policy_fromto = fromto_logits.reshape(x.shape[0], N_SQUARES * N_SQUARES)
        policy_promo = self.policy_promo(x)  # [B, 64, 4]

        pooled = torch.cat([x.mean(dim=1), x.max(dim=1).values, cond], dim=-1)  # [B, 3D]
        hidden = self.pool_mlp(pooled)
        wdl_logits = self.wdl_head(hidden)
        blunder_logit = self.blunder_head(hidden).squeeze(-1)
        concepts = self.concepts(x)

        return {
            "wdl_logits": wdl_logits,
            "policy_fromto_logits": policy_fromto,
            "policy_promo_logits": policy_promo,
            "blunder_logit": blunder_logit,
            "concepts": concepts,
        }

    def count_parameters(self) -> int:
        return sum(p.numel() for p in self.parameters() if p.requires_grad)


class OnnxChessformer(nn.Module):
    """ONNX-facing wrapper: masked softmax policy + sigmoid blunder + int32 Elo inputs."""

    def __init__(self, model: Chessformer):
        super().__init__()
        self.model = model

    def forward(
        self,
        board_feat: torch.Tensor,
        self_elo: torch.Tensor,
        oppo_elo: torch.Tensor,
        legal_mask: torch.Tensor,
    ):
        out = self.model(board_feat, self_elo.long(), oppo_elo.long())
        wdl_probs = torch.softmax(out["wdl_logits"], dim=-1)
        masked = out["policy_fromto_logits"].masked_fill(legal_mask < 0.5, -1.0e9)
        policy_probs = torch.softmax(masked, dim=-1)
        promo_probs = torch.softmax(out["policy_promo_logits"], dim=-1)
        blunder_prob = torch.sigmoid(out["blunder_logit"])
        concepts = out["concepts"]
        return wdl_probs, policy_probs, promo_probs, blunder_prob, concepts


def build_model_from_config(cfg_dict: dict | None = None) -> Chessformer:
    return Chessformer(ChessformerConfig(**(cfg_dict or {})))
