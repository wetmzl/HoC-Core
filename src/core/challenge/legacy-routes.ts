import type { FlowDefinition } from "../flow/schema";
import type { ProgramDefinition } from "../flow/program";
import { compileLegacyFlow } from "../flow/program-templates";
import { BOSS_NODE_ID, guardNodeId } from "./flow";

// 技术债：早期四守卫模板把失败终点固化在包和存档里。停止支持这些模板后移除迁移。
export function upgradeLegacyBossFlow(flow: FlowDefinition): FlowDefinition {
  const boss = flow.nodes.find(node => node.id === BOSS_NODE_ID);
  const guards = flow.nodes.filter(node => node !== boss);
  if (flow.completionId !== flow.id || boss?.recordResult !== "always" || boss.routes.defeat.type !== "finish"
    || boss.routes.defeat.result !== "defeat" || boss.routes.victory.type !== "finish" || boss.routes.victory.result !== "victory"
    || boss.routes.escaped.type !== "finish" || boss.routes.escaped.result !== "abandoned"
    || flow.presentation?.backgroundCharacterId !== boss.opponentId || guards.length !== 4
    || !guards.every(node => node.id === guardNodeId(node.opponentId) && node.recordResult === "never"
      && Object.values(node.routes).every(route => route.type === "selection"))) return flow;
  return { ...flow, nodes: flow.nodes.map(node => node === boss
    ? { ...boss, routes: { ...boss.routes, defeat: { type: "selection" } } } : node) };
}

export function upgradeLegacyBossProgram(program: ProgramDefinition): ProgramDefinition {
  const legacy = program.legacyDefinition;
  if (!legacy) return program;
  const updated = upgradeLegacyBossFlow(legacy);
  // Both graphs have passed the same schema. Preserve independently authored executable nodes.
  if (updated === legacy || JSON.stringify(program) !== JSON.stringify(compileLegacyFlow(legacy))) return program;
  return compileLegacyFlow(updated);
}
