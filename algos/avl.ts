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
  // @step "update height of {n.key}"
  n.height = 1 + Math.max(height(n.left), height(n.right))
}

function rotateLeft(x: Node): Node {
  const y = x.right!
  // @step "{x.key} takes {y.key}'s left subtree as its right"
  x.right = y.left
  // @step "{x.key} becomes {y.key}'s left child"
  y.left = x
  update(x)
  update(y)
  // @step "{y.key} is the new root of this subtree"
  return y
}

function rotateRight(y: Node): Node {
  const x = y.left!
  // @step "{y.key} takes {x.key}'s right subtree as its left"
  y.left = x.right
  // @step "{y.key} becomes {x.key}'s right child"
  x.right = y
  update(y)
  update(x)
  // @step "{x.key} is the new root of this subtree"
  return x
}

function insertAt(node: Node | null, key: number): Node {
  // @step "empty spot? place {key} here"
  if (node === null) return new Node(key)
  // @step "{key} < {node.key}? go left"
  if (key < node.key) node.left = insertAt(node.left, key)
  // @step "{key} > {node.key}? go right"
  else if (key > node.key) node.right = insertAt(node.right, key)
  // @step "{key} is already in the tree"
  else return node
  update(node)
  const balance = height(node.left) - height(node.right)
  // @step "balance {balance} at {node.key}, left heavy?"
  if (balance > 1) {
    // @step "{key} > {node.left!.key}? rotate left at {node.left!.key} first"
    if (key > node.left!.key) node.left = rotateLeft(node.left!)
    // @step "rotate right at {node.key}"
    return rotateRight(node)
  }
  // @step "balance {balance} at {node.key}, right heavy?"
  if (balance < -1) {
    // @step "{key} < {node.right!.key}? rotate right at {node.right!.key} first"
    if (key < node.right!.key) node.right = rotateRight(node.right!)
    // @step "rotate left at {node.key}"
    return rotateLeft(node)
  }
  return node
}

/** @action */
export function insert(tree: Tree, key: number): void {
  // @step "insert {key}"
  tree.root = insertAt(tree.root, key)
}
