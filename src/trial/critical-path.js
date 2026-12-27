function invalid(message) {
  throw Object.assign(new Error(message), { statusCode: 400 });
}

// Calendar days are zero-based and inclusive. Use the selected schedule's
// finish as the CPM endpoint: contract slack is a separate project metric.
// Keep any extra wait after all predecessors as a fixed organizational lag
// for this run, never as an inferred technical acceptance requirement.
export function criticalPath(tasks) {
  if (!Array.isArray(tasks)) invalid("关键线路需要工序列表");
  const graph = new Map();
  for (const task of tasks) {
    if (typeof task?.id !== "string" || !task.id.trim() || graph.has(task.id)) invalid("关键线路工序编号缺失或重复");
    if (!Number.isSafeInteger(task.startDay) || !Number.isSafeInteger(task.endDay) || task.endDay >= Number.MAX_SAFE_INTEGER
        || task.startDay < 0 || task.endDay < task.startDay) invalid("关键线路工序起止日期无效");
    if (!Array.isArray(task.predecessors)) invalid("关键线路缺少前置列表");
    const item = { ...task, predecessors: [...new Set(task.predecessors)] };
    graph.set(item.id, { item, incoming: item.predecessors.length, next: [] });
  }
  const order = [];
  for (const node of graph.values()) {
    if (!node.incoming) order.push(node);
    for (const id of node.item.predecessors) {
      const prior = graph.get(id);
      if (!prior) invalid("关键线路引用了不存在的前置工序");
      prior.next.push(node);
    }
  }
  for (const node of order) {
    for (const child of node.next) if (--child.incoming === 0) order.push(child);
  }
  if (order.length !== tasks.length) invalid("关键线路前置关系形成循环");

  let durationDays = 0;
  let tail;
  for (const node of order) {
    const item = node.item;
    let ready = 0;
    for (const id of item.predecessors) {
      const prior = graph.get(id);
      if (prior.item.ef + 1 > ready) {
        ready = prior.item.ef + 1;
        node.driver = prior;
      }
    }
    item.lagDays = item.startDay - ready;
    if (item.lagDays < 0) invalid("关键线路后序开工早于前置工序完成后的次日");
    item.es = ready + item.lagDays;
    item.ef = item.es + (item.endDay - item.startDay);
    if (item.ef + 1 > durationDays) {
      durationDays = item.ef + 1;
      tail = node;
    }
  }

  for (let i = order.length - 1; i >= 0; --i) {
    const { item, next } = order[i];
    item.lf = durationDays - 1;
    let freeFinish = item.lf;
    for (const { item: child } of next) {
      item.lf = Math.min(item.lf, child.ls - child.lagDays - 1);
      freeFinish = Math.min(freeFinish, child.es - child.lagDays - 1);
    }
    item.ls = item.lf - (item.ef - item.es);
    item.totalFloat = item.ls - item.es;
    item.freeFloat = freeFinish - item.ef;
    item.critical = item.totalFloat === 0;
  }
  const pathIds = [];
  for (let node = tail; node; node = node.driver) pathIds.push(node.item.id);
  const items = order.map(node => node.item);
  return { durationDays, criticalIds: items.filter(item => item.critical).map(item => item.id),
    pathIds: pathIds.reverse(), items };
}
