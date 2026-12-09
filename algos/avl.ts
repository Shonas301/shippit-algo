export class Node {
  key: number
  left: Node | null = null
  right: Node | null = null
  height = 1
  constructor(key: number) {
    this.key = key
  }
}

export class Tree {
  root: Node | null = null
}

// @inline
function height(n: Node | null): number {
  return n ? n.height : 0
}

function update(n: Node): void {
  n.height = 1 + Math.max(height(n.left), height(n.right))
}

function rotateLeft(x: Node): Node {
  const y = x.right!
  x.right = y.left
  y.left = x
  update(x)
  update(y)
  return y
}

function rotateRight(y: Node): Node {
  const x = y.left!
  y.left = x.right
  x.right = y
  update(y)
  update(x)
  return x
}

function insertAt(node: Node | null, key: number): Node {
  if (node === null) return new Node(key)
  if (key < node.key) node.left = insertAt(node.left, key)
  else if (key > node.key) node.right = insertAt(node.right, key)
  else return node
  update(node)
  const balance = height(node.left) - height(node.right)
  if (balance > 1) {
    if (key > node.left!.key) node.left = rotateLeft(node.left!)
    return rotateRight(node)
  }
  if (balance < -1) {
    if (key < node.right!.key) node.right = rotateRight(node.right!)
    return rotateLeft(node)
  }
  return node
}

/** @action */
export function insert(tree: Tree, key: number): void {
  tree.root = insertAt(tree.root, key)
}
