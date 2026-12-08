import { workspaceHeadSchema, workspaceSnapshotSchema, type CurrentWorkspaceSnapshot } from '../../../shared';
import { canonicalJson, matchesCanonicalHash, sha256Hex } from '../../domain/revisions/canonical-json';
import { persistCurrentWorkspace, projectWorkspace } from '../../lib/workspace-metadata';

function legacyRevision(input: unknown, workspaceId: string, revisionId: string) {
  const parsed = workspaceSnapshotSchema.safeParse(input);
  if (!parsed.success || parsed.data.schemaVersion === 5 || parsed.data.workspaceId !== workspaceId || parsed.data.revisionId !== revisionId) {
    throw new Error('Expected a matching 3.1 workspace revision');
  }
  // Validate the parsed shape while keeping the input order in business JSON.
  return input as typeof parsed.data;
}

function ruleReferences(snapshot: CurrentWorkspaceSnapshot, origins: string[]) {
  const references: Array<{ template: string; field: string; profiles: string[] }> = [];
  for (const asset of Object.values(snapshot.assets.templates)) {
    const profiles = snapshot.profiles.filter(profile => profile.templateUrl === asset.path).map(profile => profile.name);
    function visit(value: unknown, field: string) {
      if (typeof value === 'string') {
        if (!/^(?:https?:\/\/|\/\/|\/rules\/)/i.test(value)) return;
        try {
          const url = new URL(value, origins[0]);
          if (origins.includes(url.origin) && /^\/rules\/(?:[^/]+\/)?[^/]+\.(?:json|srs)$/i.test(url.pathname)) {
            references.push({ template: asset.path, field, profiles });
          }
        } catch {
          // Non-URL strings are allowed in template fields.
        }
        return;
      }
      if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) visit(child, `${field}/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`);
      }
    }
    visit(asset.content, '');
  }
  return references;
}

export async function prepareUpgrade(input: {
  head: unknown;
  current: unknown;
  previous?: unknown;
  expectedHeadEtag: string;
  origin: string;
  additionalOrigins?: string[];
}) {
  const head = workspaceHeadSchema.safeParse(input.head);
  if (!head.success || !input.expectedHeadEtag.trim()) throw new Error('A valid 3.1 head document and its ETag are required');
  const { workspaceId, currentRevision, previousRevision, contentHash } = head.data;
  const current = legacyRevision(input.current, workspaceId, currentRevision);
  if (current.previousRevisionId !== previousRevision || !(await matchesCanonicalHash(current, contentHash))) {
    throw new Error('The supplied current revision does not match the head chain or hash');
  }
  const previous = previousRevision ? legacyRevision(input.previous, workspaceId, previousRevision) : null;
  const origins = [input.origin, ...(input.additionalOrigins ?? [])].map(address => new URL(address).origin);
  if (origins.some(origin => !origin.startsWith('https://'))) throw new Error('The existing public Worker origins must use HTTPS');

  async function convert(source: typeof current, parent: string | null) {
    const workspace = source.schemaVersion === 3 ? source : projectWorkspace(source);
    const revisionId = `m32-${await sha256Hex(canonicalJson({ source, parent }))}`;
    const snapshot = persistCurrentWorkspace({ ...workspace, revisionId, previousRevisionId: parent });
    return { snapshot, contentHash: await sha256Hex(canonicalJson(snapshot)) };
  }

  const convertedPrevious = previous ? await convert(previous, previous.previousRevisionId) : null;
  const converted = await convert(current, convertedPrevious?.snapshot.revisionId ?? null);
  return {
    head: { ...head.data, currentRevision: converted.snapshot.revisionId,
      previousRevision: converted.snapshot.previousRevisionId, contentHash: converted.contentHash },
    revisions: convertedPrevious ? [convertedPrevious, converted] : [converted],
    report: {
      expectedHeadEtag: input.expectedHeadEtag,
      originalCurrentRevision: currentRevision,
      originalPreviousRevision: previousRevision,
      oldSyncBase: current.sync.baseFormatVersion ?? (current.sync.baseWorkspaceRevision ? 2 : null),
      retiredRuleSets: Object.keys(current.assets.rulesets).length,
      ruleReferences: ruleReferences(converted.snapshot, origins),
    },
  };
}
