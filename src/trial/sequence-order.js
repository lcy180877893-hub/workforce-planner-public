// Technical links are hard constraints. Only compare priority among ready tasks.
// Keep the input immutable so that the original quantity numbers remain traceable.
export function orderItems(items, dependencies, rulesItems) {
  const nodes = new Map(items.map(({ itemId }, index) =>
    [itemId, { itemId, index, count: 0, next: new Set(), rank: Infinity }]));
  const invalid = message => { throw Object.assign(new Error(message), { statusCode: 400 }); };
  if (nodes.size !== items.length) invalid("工序编号重复，无法判断施工顺序");
  for (const { itemId, rank } of rulesItems) {
    if (nodes.has(itemId) && Number.isFinite(rank)) nodes.get(itemId).rank = rank;
  }
  for (const { beforeItemId, afterItemId } of dependencies) {
    const source = nodes.get(beforeItemId);
    const target = nodes.get(afterItemId);
    if (!source || !target) invalid("施工顺序引用了未录入的工序");
    if (!source.next.has(target)) {
      source.next.add(target);
      target.count++;
    }
  }
  const order = [];
  // Give the matching aftercare first access to the next scheduling slot.
  // A lower sort key on a different pour must not postpone this handover.
  const aftercare = new Set(rulesItems.filter(item => ["主体养护", "基础养护"].includes(item.stage)).map(item => item.itemId));
  const pours = new Set(rulesItems.filter(item => ["主体浇筑", "基础浇筑"].includes(item.stage)).map(item => item.itemId));
  const ready = [...nodes.values()].filter(n => !n.count);
  while (ready.length) {
    let first = 0;
    for (let i = 1; i < ready.length; i++) {
      if (ready[i].rank < ready[first].rank ||
          (ready[i].rank === ready[first].rank && ready[i].index < ready[first].index)) first = i;
    }
    const [node] = ready.splice(first, 1);
    order.push(node.itemId);
    for (const next of node.next) {
      if (pours.has(node.itemId) && aftercare.has(next.itemId)) next.rank = -1;
      if (--next.count === 0) ready.push(next);
    }
  }
  if (order.length !== items.length) {
    const unresolved = items.filter(item => nodes.get(item.itemId).count > 0).slice(0, 4);
    invalid("施工前置形成循环，请核对施工部位及先后关系（" + unresolved.map(item => item.name || item.itemId).join("、") + "）");
  }
  return order;
}
