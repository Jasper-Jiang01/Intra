export type RiskTier = 'L0_read' | 'L1_draft' | 'L2_blocked';

export interface EnhancedAuditMetadata {
  partition?: string;
  profileId?: string;
  riskTier: RiskTier;
  redactedCategoryCount: number;
  evidenceId?: string;
  requestId?: string;
}

/**
 * Skydive Flow-Enhancer analogue: enriches zero-body audit/lineage events with strictly
 * structured metadata tags (partition, profileId, riskTier, redaction count) — never raw text.
 */
export function enhanceAuditMetadata(input: {
  decision: string;
  partition?: string;
  profileId?: string;
  excludedCategories?: readonly string[];
  evidenceId?: string;
  requestId?: string;
}): EnhancedAuditMetadata {
  const isBlocked =
    input.decision.startsWith('denied_') ||
    input.decision === 'prompt_injection_flagged' ||
    input.decision === 'kill_switch_frozen';
  const riskTier: RiskTier = isBlocked ? 'L2_blocked' : 'L0_read';
  return {
    ...(input.partition ? { partition: input.partition.slice(0, 64) } : {}),
    ...(input.profileId ? { profileId: input.profileId.slice(0, 64) } : {}),
    riskTier,
    redactedCategoryCount: input.excludedCategories?.length ?? 0,
    ...(input.evidenceId ? { evidenceId: input.evidenceId.slice(0, 32) } : {}),
    ...(input.requestId ? { requestId: input.requestId.slice(0, 64) } : {}),
  };
}

export type LineageNodeKind =
  | 'principal'
  | 'partition'
  | 'resource'
  | 'snapshot'
  | 'policy'
  | 'alert';

export type LineageEdgeKind =
  | 'requested'
  | 'extracted_from'
  | 'approved_by_human'
  | 'consumed_once_by'
  | 'blocked_by_policy'
  | 'burned'
  | 'triggered_alert';

export type LineageMetaValue = string | number | boolean;

export interface LineageNode {
  id: string;
  kind: LineageNodeKind;
  label: string;
  createdAt: string;
  updatedAt: string;
  metadata?: Record<string, LineageMetaValue>;
}

export interface LineageEdge {
  id: string;
  from: string;
  to: string;
  kind: LineageEdgeKind;
  timestamp: string;
  metadata?: Record<string, LineageMetaValue>;
}

export interface LineageGraphSnapshot {
  nodes: LineageNode[];
  edges: LineageEdge[];
}

function sanitizeMeta(
  meta?: Record<string, LineageMetaValue | undefined>,
): Record<string, LineageMetaValue> | undefined {
  if (!meta) return undefined;
  const clean: Record<string, LineageMetaValue> = {};
  for (const [k, v] of Object.entries(meta)) {
    if (v === undefined) continue;
    clean[k] = typeof v === 'string' ? v.slice(0, 96) : v;
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

/**
 * Bounded, zero-body in-memory directed lineage graph inspired by Skydive's topology graph.
 * Retains audit relationships (principal -> partition -> resource -> snapshot -> alert)
 * even after single-use payload memory burn, without ever storing page bodies, stack traces, or tokens.
 */
export class ZeroBodyLineageGraph {
  private readonly nodes = new Map<string, LineageNode>();
  private edges: LineageEdge[] = [];
  private readonly maxNodes: number;
  private readonly maxEdges: number;
  private edgeSeq = 0;

  constructor(options?: { maxNodes?: number; maxEdges?: number }) {
    this.maxNodes = options?.maxNodes ?? 300;
    this.maxEdges = options?.maxEdges ?? 600;
  }

  upsertNode(input: {
    id: string;
    kind: LineageNodeKind;
    label: string;
    metadata?: Record<string, LineageMetaValue | undefined>;
  }): LineageNode {
    const now = new Date().toISOString();
    const safeLabel = input.label.slice(0, 80);
    const safeMeta = sanitizeMeta(input.metadata);
    const existing = this.nodes.get(input.id);

    if (existing) {
      existing.label = safeLabel;
      existing.updatedAt = now;
      if (safeMeta) {
        existing.metadata = { ...(existing.metadata ?? {}), ...safeMeta };
      }
      return structuredClone(existing);
    }

    if (this.nodes.size >= this.maxNodes) {
      const oldestKey = this.nodes.keys().next().value;
      if (oldestKey !== undefined) {
        this.nodes.delete(oldestKey);
        this.edges = this.edges.filter((e) => e.from !== oldestKey && e.to !== oldestKey);
      }
    }

    const node: LineageNode = {
      id: input.id.slice(0, 96),
      kind: input.kind,
      label: safeLabel,
      createdAt: now,
      updatedAt: now,
      ...(safeMeta ? { metadata: safeMeta } : {}),
    };
    this.nodes.set(node.id, node);
    return structuredClone(node);
  }

  addEdge(input: {
    from: string;
    to: string;
    kind: LineageEdgeKind;
    metadata?: Record<string, LineageMetaValue | undefined>;
  }): LineageEdge {
    this.edgeSeq += 1;
    const safeMeta = sanitizeMeta(input.metadata);
    const edge: LineageEdge = {
      id: `edge_${this.edgeSeq}`,
      from: input.from.slice(0, 96),
      to: input.to.slice(0, 96),
      kind: input.kind,
      timestamp: new Date().toISOString(),
      ...(safeMeta ? { metadata: safeMeta } : {}),
    };
    this.edges.push(edge);
    if (this.edges.length > this.maxEdges) {
      this.edges.splice(0, this.edges.length - this.maxEdges);
    }
    return structuredClone(edge);
  }

  getSnapshot(): LineageGraphSnapshot {
    return {
      nodes: [...this.nodes.values()].map((n) => structuredClone(n)),
      edges: this.edges.map((e) => structuredClone(e)),
    };
  }

  getSummary(): { nodeCount: number; edgeCount: number } {
    return {
      nodeCount: this.nodes.size,
      edgeCount: this.edges.length,
    };
  }

  getLineageForEvidence(evidenceId: string): LineageGraphSnapshot {
    const rootId = `snapshot:${evidenceId}`;
    return this.subgraphAround(rootId);
  }

  getLineageForPrincipal(principalId: string): LineageGraphSnapshot {
    const rootId = `principal:${principalId}`;
    return this.subgraphAround(rootId);
  }

  clear(): void {
    this.nodes.clear();
    this.edges.length = 0;
  }

  private subgraphAround(rootId: string): LineageGraphSnapshot {
    const relatedEdges = this.edges.filter((e) => e.from === rootId || e.to === rootId);
    const nodeIds = new Set<string>([rootId]);
    for (const e of relatedEdges) {
      nodeIds.add(e.from);
      nodeIds.add(e.to);
    }
    const relatedNodes: LineageNode[] = [];
    for (const id of nodeIds) {
      const found = this.nodes.get(id);
      if (found) relatedNodes.push(structuredClone(found));
    }
    return {
      nodes: relatedNodes,
      edges: relatedEdges.map((e) => structuredClone(e)),
    };
  }
}
