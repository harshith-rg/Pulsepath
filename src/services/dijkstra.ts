/**
 * Dijkstra's shortest-path algorithm on a compact (CSR) directed road graph.
 *
 * The same algorithm is run twice per dispatch with a different edge cost:
 *   - "shortest": cost = road length (metres)
 *   - "fastest" : cost = travel time (seconds) including live/modelled traffic
 *
 * A binary min-heap with lazy deletion gives O((V + E) log V).
 */

export interface CsrGraph {
  /** number of nodes */
  n: number
  nodeLat: Float64Array
  nodeLng: Float64Array
  /** edges of node i are adjStart[i] .. adjStart[i+1]-1 */
  adjStart: Uint32Array
  adjTo: Uint32Array
}

export interface DijkstraResult {
  /** node indices from source to target, empty when unreachable */
  nodes: number[]
  /** edge indices (into adjTo) used between consecutive nodes */
  edges: number[]
  cost: number
  nodesExpanded: number
  reachable: boolean
}

class MinHeap {
  private keys: number[] = []
  private vals: number[] = []
  get size() {
    return this.keys.length
  }
  push(key: number, val: number) {
    const k = this.keys
    const v = this.vals
    let i = k.length
    k.push(key)
    v.push(val)
    while (i > 0) {
      const p = (i - 1) >> 1
      if (k[p] <= key) break
      k[i] = k[p]
      v[i] = v[p]
      i = p
    }
    k[i] = key
    v[i] = val
  }
  pop(): [number, number] {
    const k = this.keys
    const v = this.vals
    const topKey = k[0]
    const topVal = v[0]
    const lastKey = k.pop() as number
    const lastVal = v.pop() as number
    const n = k.length
    if (n > 0) {
      let i = 0
      for (;;) {
        let c = 2 * i + 1
        if (c >= n) break
        if (c + 1 < n && k[c + 1] < k[c]) c++
        if (k[c] >= lastKey) break
        k[i] = k[c]
        v[i] = v[c]
        i = c
      }
      k[i] = lastKey
      v[i] = lastVal
    }
    return [topKey, topVal]
  }
}

/**
 * @param edgeCost cost of traversing edge `e` (index into adjTo); must be >= 0
 */
export function dijkstra(
  g: CsrGraph,
  source: number,
  target: number,
  edgeCost: (edge: number) => number,
): DijkstraResult {
  const dist = new Float64Array(g.n).fill(Infinity)
  const prevNode = new Int32Array(g.n).fill(-1)
  const prevEdge = new Int32Array(g.n).fill(-1)
  const done = new Uint8Array(g.n)
  const heap = new MinHeap()
  let expanded = 0

  dist[source] = 0
  heap.push(0, source)

  while (heap.size > 0) {
    const [d, u] = heap.pop()
    if (done[u]) continue
    done[u] = 1
    expanded++
    if (u === target) break
    for (let e = g.adjStart[u]; e < g.adjStart[u + 1]; e++) {
      const v = g.adjTo[e]
      if (done[v]) continue
      const nd = d + edgeCost(e)
      if (nd < dist[v]) {
        dist[v] = nd
        prevNode[v] = u
        prevEdge[v] = e
        heap.push(nd, v)
      }
    }
  }

  if (!Number.isFinite(dist[target])) {
    return { nodes: [], edges: [], cost: Infinity, nodesExpanded: expanded, reachable: false }
  }
  const nodes: number[] = []
  const edges: number[] = []
  for (let cur = target; cur !== -1; cur = prevNode[cur]) {
    nodes.push(cur)
    if (prevEdge[cur] !== -1) edges.push(prevEdge[cur])
  }
  nodes.reverse()
  edges.reverse()
  return { nodes, edges, cost: dist[target], nodesExpanded: expanded, reachable: true }
}
