import { RouteConfig, RouteMatchResult, HttpMethod } from '../types';
import { LRUCache } from 'lru-cache';

interface TrieNode {
  children: Map<string, TrieNode>;
  paramChild?: TrieNode;
  wildcardChild?: TrieNode;
  catchAllChild?: TrieNode;
  routes: Map<HttpMethod, RouteConfig>;
  paramName?: string;
  segment: string;
}

export class Router {
  private root: TrieNode;
  private routes: Map<string, RouteConfig> = new Map();
  private matchCache: LRUCache<string, RouteMatchResult>;

  constructor(routes: RouteConfig[] = [], cacheSize: number = 1000) {
    this.root = this.createNode('');
    this.matchCache = new LRUCache<string, RouteMatchResult>({ max: cacheSize });

    for (const route of routes) {
      this.addRoute(route);
    }
  }

  private createNode(segment: string): TrieNode {
    return {
      children: new Map(),
      routes: new Map(),
      segment,
    };
  }

  addRoute(route: RouteConfig): void {
    if (route.enabled === false) return;

    this.routes.set(route.id, route);
    this.matchCache.clear();

    const pathSegments = this.splitPath(route.path);
    let current = this.root;

    for (let i = 0; i < pathSegments.length; i++) {
      const segment = pathSegments[i];
      const isLast = i === pathSegments.length - 1;

      if (segment.startsWith('**')) {
        if (!current.catchAllChild) {
          current.catchAllChild = this.createNode('**');
        }
        current = current.catchAllChild;
        if (isLast) {
          this.addRouteToNode(current, route);
        }
        break;
      }

      if (segment.startsWith('*')) {
        if (!current.wildcardChild) {
          current.wildcardChild = this.createNode('*');
        }
        current = current.wildcardChild;
      } else if (segment.startsWith(':')) {
        const paramName = segment.slice(1);
        if (!current.paramChild) {
          current.paramChild = this.createNode(segment);
          current.paramChild.paramName = paramName;
        }
        current = current.paramChild;
      } else {
        if (!current.children.has(segment)) {
          current.children.set(segment, this.createNode(segment));
        }
        current = current.children.get(segment)!;
      }

      if (isLast) {
        this.addRouteToNode(current, route);
      }
    }
  }

  private addRouteToNode(node: TrieNode, route: RouteConfig): void {
    for (const method of route.methods) {
      const existing = node.routes.get(method);
      if (!existing) {
        node.routes.set(method, route);
      } else {
        if ((route.priority || 0) > (existing.priority || 0)) {
          node.routes.set(method, route);
        }
      }
    }
  }

  removeRoute(routeId: string): void {
    const route = this.routes.get(routeId);
    if (!route) return;

    this.routes.delete(routeId);
    this.matchCache.clear();
    this.rebuildTrie();
  }

  private rebuildTrie(): void {
    this.root = this.createNode('');
    for (const route of this.routes.values()) {
      this.addRoute(route);
    }
  }

  updateRoute(route: RouteConfig): void {
    this.removeRoute(route.id);
    this.addRoute(route);
  }

  getAllRoutes(): RouteConfig[] {
    return Array.from(this.routes.values());
  }

  getRouteById(routeId: string): RouteConfig | undefined {
    return this.routes.get(routeId);
  }

  match(
    path: string,
    method: HttpMethod
  ): RouteMatchResult | null {
    const cacheKey = `${method}:${path}`;
    const cached = this.matchCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    const pathSegments = this.splitPath(path);
    const matches: RouteMatchResult[] = [];

    this.searchTrie(this.root, pathSegments, 0, method, {}, matches);

    const enabledMatches = matches.filter((m) => m.route.enabled !== false);

    if (enabledMatches.length === 0) {
      return null;
    }

    enabledMatches.sort((a, b) => {
      if (a.pathSpecificity !== b.pathSpecificity) {
        return b.pathSpecificity - a.pathSpecificity;
      }
      return (b.route.priority || 0) - (a.route.priority || 0);
    });

    const result = enabledMatches[0];
    this.matchCache.set(cacheKey, result);
    return result;
  }

  private searchTrie(
    node: TrieNode,
    segments: string[],
    index: number,
    method: HttpMethod,
    params: Record<string, string>,
    matches: RouteMatchResult[]
  ): void {
    if (index === segments.length) {
      const route = this.getRouteForMethod(node, method);
      if (route) {
        const pathSpec = this.calculatePathSpecificity(route.path);
        matches.push({
          route,
          params: { ...params },
          pathSpecificity: pathSpec,
          specificity: pathSpec * 100000 + (route.priority || 0),
        });
      }

      if (node.catchAllChild) {
        const catchAllRoute = this.getRouteForMethod(node.catchAllChild, method);
        if (catchAllRoute) {
          const catchAllParams = { ...params, ['**']: '' };
          const pathSpec = this.calculatePathSpecificity(catchAllRoute.path) - 1;
          matches.push({
            route: catchAllRoute,
            params: catchAllParams,
            pathSpecificity: pathSpec,
            specificity: pathSpec * 100000 + (catchAllRoute.priority || 0),
          });
        }
      }
      return;
    }

    const currentSegment = segments[index];

    if (node.catchAllChild) {
      const remainingPath = segments.slice(index).join('/');
      const catchAllRoute = this.getRouteForMethod(node.catchAllChild, method);
      if (catchAllRoute) {
        const catchAllParams = { ...params, ['**']: remainingPath };
        const pathSpec = this.calculatePathSpecificity(catchAllRoute.path);
        matches.push({
          route: catchAllRoute,
          params: catchAllParams,
          pathSpecificity: pathSpec,
          specificity: pathSpec * 100000 + (catchAllRoute.priority || 0),
        });
      }
    }

    const staticChild = node.children.get(currentSegment);
    if (staticChild) {
      this.searchTrie(staticChild, segments, index + 1, method, params, matches);
    }

    if (node.paramChild && node.paramChild.paramName) {
      const newParams = { ...params, [node.paramChild.paramName]: currentSegment };
      this.searchTrie(node.paramChild, segments, index + 1, method, newParams, matches);
    }

    if (node.wildcardChild) {
      this.searchTrie(node.wildcardChild, segments, index + 1, method, params, matches);
    }
  }

  private getRouteForMethod(node: TrieNode, method: HttpMethod): RouteConfig | undefined {
    return node.routes.get(method) || node.routes.get('*');
  }

  private calculatePathSpecificity(path: string): number {
    const segments = this.splitPath(path);
    let pathSpecificity = 0;

    for (const segment of segments) {
      if (segment.startsWith('**')) {
        pathSpecificity += 1;
      } else if (segment.startsWith('*')) {
        pathSpecificity += 10;
      } else if (segment.startsWith(':')) {
        pathSpecificity += 100;
      } else {
        pathSpecificity += 1000;
      }
    }

    pathSpecificity += segments.length * 10;

    return pathSpecificity;
  }

  private splitPath(path: string): string[] {
    return path.split('/').filter((s) => s.length > 0);
  }

  clear(): void {
    this.routes.clear();
    this.root = this.createNode('');
    this.matchCache.clear();
  }
}
