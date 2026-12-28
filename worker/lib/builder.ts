import { applyFilters, mergeFilterNodes, type FilterNode, type ProfileDefinition } from '../../shared';
import { z } from 'zod';

type JsonObject = Record<string, unknown>;

export class ProfileBuildValidationError extends Error {}

function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export interface BuildResourceLoader {
  loadTemplate(templateUrl: string): Promise<unknown>;
  loadRepoJson(path: string): Promise<unknown>;
}

const ip = z.union([z.ipv4(), z.ipv6()]);

function validateResolvers(template: JsonObject, nodes: Set<FilterNode>) {
  const dns = template.dns;
  const servers = isJsonObject(dns) && Array.isArray(dns.servers) ? dns.servers : [];
  const tags = new Set(servers.filter(isJsonObject).map(server => server.tag));
  const fallback = isJsonObject(template.route) ? template.route.default_domain_resolver : undefined;
  for (const node of nodes) {
    if (node.detour) continue;
    const resolver = node.domain_resolver ?? fallback;
    if (resolver !== undefined) {
      const tag = isJsonObject(resolver) ? resolver.server : resolver;
      if (typeof tag !== 'string' || !tag || !tags.has(tag)) {
        throw new ProfileBuildValidationError('Unknown DNS server in domain resolver');
      }
    } else if (servers.length > 1 && typeof node.server === 'string' && !ip.safeParse(node.server).success) {
      throw new ProfileBuildValidationError('Multiple DNS servers require a domain resolver for hostname outbounds');
    }
  }
}

export async function buildProfile(
  profile: ProfileDefinition,
  resources: BuildResourceLoader,
): Promise<string> {
  const templateUrl = profile.templateUrl;
  const [source, nodes] = await Promise.all([
    resources.loadTemplate(templateUrl),
    Promise.all(profile.nodesPaths.map(path => resources.loadRepoJson(path))),
  ]);
  
  // Resource loaders may cache parsed JSON objects across concurrent profile
  // builds. Every build must own the objects it mutates.
  if (source == null) throw new ProfileBuildValidationError('Template not found');
  if (!isJsonObject(source)) throw new ProfileBuildValidationError('Template must be a JSON object');
  const template = structuredClone(source);
  const nodesData = structuredClone(nodes);
  const templateInbounds = Array.isArray(template.inbounds) ? template.inbounds.filter(isJsonObject) : [];
  const templateOutbounds = Array.isArray(template.outbounds) ? template.outbounds.filter(isJsonObject) : [];
  if (Array.isArray(template.inbounds)) template.inbounds = templateInbounds;
  if (Array.isArray(template.outbounds)) template.outbounds = templateOutbounds;

  // Step 2: Insert inbound nodes
  if (nodesData.length) {
    const inboundsArray = mergeFilterNodes(nodesData, 'inbounds').nodes;
    const inboundTags = new Set(templateInbounds.flatMap(item => typeof item.tag === 'string' && item.tag ? [item.tag] : []));
    if (profile.inboundRules && profile.inboundRules.length > 0) {
      const insertionCursors = new Map<string, number>();
      profile.inboundRules.forEach(rule => {
        if (!rule.tag || !rule.filters) return;
        const matched = applyFilters(inboundsArray, rule.filters).filter(node => {
          if (inboundTags.has(node.tag)) return false;
          inboundTags.add(node.tag);
          return true;
        });
        if (matched.length > 0) {
          const idx = insertionCursors.get(rule.tag) ?? templateInbounds.findIndex(item => item.tag === rule.tag);
          if (idx !== -1) {
            const insertionAt = idx + 1;
            templateInbounds.splice(insertionAt, 0, ...matched);
            for (const [tag, cursor] of insertionCursors) {
              if (cursor >= insertionAt) insertionCursors.set(tag, cursor + matched.length);
            }
            insertionCursors.set(rule.tag, insertionAt + matched.length - 1);
          } else {
            templateInbounds.push(...matched);
          }
        }
      });
      template.inbounds = templateInbounds;
    }
  }

  // Step 3: Insert outbound nodes
  if (nodesData.length) {
    const outboundsArray = mergeFilterNodes(nodesData, 'outbounds').nodes;

    if (outboundsArray.length > 0) {
      template.outbounds = templateOutbounds;
      const existingOutboundTags = new Set(templateOutbounds.flatMap(item => typeof item.tag === 'string' && item.tag ? [item.tag] : []));
      const matchedOutbounds = new Set<FilterNode>();

      templateOutbounds.forEach(outbound => {
        const rules = profile.rules.filter(r => r.group === outbound.tag && r.filters);
        if (rules.length && Array.isArray(outbound.outbounds)) {
          const groupTags = new Set(outbound.outbounds.filter((item): item is string => typeof item === 'string'));
          for (const rule of rules) {
            const matched = applyFilters(outboundsArray, rule.filters);
            for (const node of matched) {
              if (!groupTags.has(node.tag)) {
                outbound.outbounds.push(node.tag);
                groupTags.add(node.tag);
              }
              matchedOutbounds.add(node);
            }
          }
        }
      });

      if (matchedOutbounds.size > 0) {
        const appended = Array.from(matchedOutbounds).filter(node => !existingOutboundTags.has(node.tag));
        if (appended.length > 0) {
          validateResolvers(template, new Set(appended));
          templateOutbounds.push(...appended);
        }
      }
    }
  }

  // Editor metadata belongs to source assets, never to a runnable config.
  // Do not traverse arbitrary maps such as transport.headers.
  const configObjects = [template, ...(Array.isArray(template.inbounds) ? template.inbounds : []),
    ...(Array.isArray(template.outbounds) ? template.outbounds : [])];
  for (const value of configObjects) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      delete value.note;
      delete value._sing_sub;
    }
  }
  return JSON.stringify(template, null, 2);
}
