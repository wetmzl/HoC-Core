import { resolveValue } from "../core/abilities/value-expressions";
import { getAbilityDefinition, getStatusDefinition, STATUS_DEFINITIONS } from "../core/abilities/registry";
import { getActiveBustLimit, type PendingTriggerPreview } from "../core/match/reducer";
import type { MatchState, GameEvent } from "../core/match/types";
import type { MatchFactBatch } from "../core/events";
import type { AbilityRule, Effect } from "../core/abilities/types";

export type AbilityNoticeTone = "player" | "ai" | "notification";

export interface AbilityNotice {
  readonly owner: "player" | "opponent" | "system";
  readonly tone: AbilityNoticeTone;
  readonly text: string;
}

function actorName(owner: "player" | "opponent", opponentName: string): string {
  return owner === "player" ? "策展人" : opponentName;
}

function modifiesPendingTriggerMisfire(rule: AbilityRule | undefined): boolean {
  return rule?.trigger === "before-trigger-pull"
    && rule.effects.some((effect) => effect.type === "add-to-pending-trigger-misfire-chance");
}

/** Readouts already show these automatic recalculations; explicit opt-in still wins. */
function shouldNotifyRule(rule: AbilityRule | undefined): boolean {
  if (rule?.notify !== undefined) return rule.notify;
  if (!rule || rule.effects.length === 0) return true;
  if (rule.trigger === "before-bust-check") {
    return !rule.effects.every((effect) => effect.type === "add-to-pending-bust-limit");
  }
  if (rule.trigger === "before-round-resolution") {
    return !rule.effects.every((effect) => effect.type === "add-to-pending-comparison-score");
  }
  if (rule.trigger === "before-ai-decision") {
    return !rule.effects.every((effect) => effect.type === "add-to-pending-ai-threshold");
  }
  return true;
}

function suitLabel(suit: "hearts" | "diamonds" | "clubs" | "spades"): string {
  if (suit === "hearts") return "红桃";
  if (suit === "diamonds") return "方块";
  if (suit === "clubs") return "梅花";
  return "黑桃";
}

function effectResultNotice(
  effect: Effect,
  event: Extract<GameEvent, { type: "ABILITY_TRIGGERED" }>,
  events: readonly GameEvent[],
  after?: MatchState
): string | null {
  if (effect.type === "add-to-pending-trigger-misfire-chance") {
    const trigger = [...events].reverse().find((candidate): candidate is Extract<GameEvent, { type: "TRIGGER_PULLED" }> => candidate.type === "TRIGGER_PULLED" && candidate.actor === event.owner);
    if (trigger) return `本轮哑火概率为${Math.round(trigger.misfireChance * 100)}%`;
  }
  if (effect.type === "reveal-hand-card-suit") {
    const target = effect.target === "owner" ? event.owner : effect.target === "rival" ? event.owner === "player" ? "opponent" : "player" : undefined;
    const viewer = effect.viewer === "owner" ? event.owner : effect.viewer === "rival" ? event.owner === "player" ? "opponent" : "player" : undefined;
    const revealed = events.filter((candidate): candidate is Extract<GameEvent, { type: "CARD_SUIT_REVEALED" }> => candidate.type === "CARD_SUIT_REVEALED" && candidate.viewer === viewer && candidate.target === target);
    if (revealed.length > 0) {
      const labels = [...new Map(revealed.map((candidate) => [candidate.cardId, suitLabel(candidate.suit)])).values()];
      const ownerLabel = target === event.owner ? "自己" : "对手";
      return effect.card === "all-current-cards"
        ? `${ownerLabel}当前所有手牌花色为${labels.join("、")}`
        : `${ownerLabel}暗牌花色为${labels[0]}`;
    }
  }
  if (effect.type === "reveal-draw-pile-top-suit") {
    const revealed = [...events].reverse().find((candidate): candidate is Extract<GameEvent, { type: "DRAW_PILE_CARD_SUIT_REVEALED" }> => candidate.type === "DRAW_PILE_CARD_SUIT_REVEALED" && candidate.viewer === event.owner);
    if (revealed) return `牌堆顶下一张牌的花色是${suitLabel(revealed.suit)}`;
  }
  if (effect.type === "cancel-pending-trigger") return "本次免于扣扳机";
  if (effect.type === "add-to-pending-bust-limit" && after) {
    const bust = [...events].reverse().find((candidate): candidate is Extract<GameEvent, { type: "BUST" }> => candidate.type === "BUST");
    const hit = [...events].reverse().find((candidate): candidate is Extract<GameEvent, { type: "PLAYER_HIT" | "OPPONENT_HIT" }> => candidate.type === "PLAYER_HIT" || candidate.type === "OPPONENT_HIT");
    const actor = bust?.actor ?? (hit?.type === "PLAYER_HIT" ? "player" : hit?.type === "OPPONENT_HIT" ? "opponent" : undefined);
    if (actor) {
      const limit = after[actor].bustLimit;
      if (limit !== undefined) return `本轮爆牌上限为${limit}点`;
    }
  }
  if (effect.type === "set-status-stacks" && after) {
    const status = after.abilities.statuses.find((candidate) => candidate.owner === event.owner && candidate.statusDefinitionId === effect.statusDefinitionId);
    if (status) return `当前值为${status.stacks}`;
  }
  return null;
}

function ruleNotice(
  event: Extract<GameEvent, { type: "ABILITY_TRIGGERED" }>,
  rule: AbilityRule | undefined,
  definition: NonNullable<ReturnType<typeof getAbilityDefinition>>,
  events: readonly GameEvent[],
  after?: MatchState
): string {
  if (rule?.notice && after) {
    try {
      const instance = after.abilities.instances.find(candidate => candidate.instanceId === event.instanceId)
        ?? { instanceId: event.instanceId, definitionId: event.definitionId, owner: event.owner, kind: definition.sourceKind, createdAtSequence: 0, parameters: {}, level: event.level };
      const value = resolveValue(rule.notice.value, {
        ability: instance, event: { trigger: rule.trigger, sourceEventId: event.instanceId, eventActor: event.owner },
        world: { hands: { player: after.player.hand, opponent: after.opponent.hand }, guns: after.roulette, shoe: after.shoe, cards: after.playerSkills.cards, skillDraws: after.playerSkills.drawCount, statuses: after.abilities.statuses }
      });
      const text = rule.notice.format === "suit-name" && ["hearts", "diamonds", "clubs", "spades"].includes(String(value)) ? suitLabel(value as "hearts" | "diamonds" | "clubs" | "spades") : String(value);
      return `${rule.notice.prefix ?? ""}${text}${rule.notice.suffix ?? ""}`;
    } catch { /* An expired observation falls back to the authored notice. */ }
  }
  if (rule?.trigger === "before-trigger-pull" && events.some((candidate) => candidate.type === "PENDING_EVENT_CANCELLED" && candidate.sourceInstanceId === event.instanceId)) return "本次免于扣扳机";
  const prevented = rule?.effects.some(effect => effect.type === "prevent-pending-defeat")
    ? events.find(candidate => candidate.type === "DEFEAT_PREVENTED" && candidate.sourceInstanceId === event.instanceId) : undefined;
  if (prevented?.type === "DEFEAT_PREVENTED") return `${prevented.actor === event.owner ? "抵御" : "帮助对手抵御"}了致命一击，对局继续。`;
  const removedCards = events.filter((candidate): candidate is Extract<GameEvent, { type: "SKILL_CARDS_REMOVED" }> => candidate.type === "SKILL_CARDS_REMOVED" && candidate.sourceInstanceId === event.instanceId);
  if (rule?.effects.some(effect => effect.type === "remove-skill-cards") && removedCards.length) return `移除${removedCards.reduce((count, entry) => count + entry.cards.length, 0)}张技能牌。`;
  const results = events.filter((candidate): candidate is Extract<GameEvent, { type: "ABILITY_RESULT" }> => candidate.type === "ABILITY_RESULT" && candidate.instanceId === event.instanceId).map((candidate) => candidate.result);
  const forecast = results.find((candidate): candidate is Extract<typeof candidate, { type: "hit-bust-forecast" }> => candidate.type === "hit-bust-forecast");
  if (forecast) return forecast.wouldBust ? "现在 Hit 会导致爆牌。" : "现在 Hit 不会导致爆牌。";
  const comparison = results.find((candidate): candidate is Extract<typeof candidate, { type: "hand-total-compared" }> => candidate.type === "hand-total-compared");
  if (comparison) return comparison.relation === "equal" ? "双方当前基础点数相同。" : comparison.relation === "higher" ? "你的当前基础点数更高。" : "对手的当前基础点数更高。";
  const gunLoad = results.find((candidate): candidate is Extract<typeof candidate, { type: "gun-bullets-added" }> => candidate.type === "gun-bullets-added");
  if (gunLoad && gunLoad.amount < 0) return `卸下${-gunLoad.amount}发子弹，当前弹巢共有${gunLoad.bullets}发。`;
  if (gunLoad) return `为${gunLoad.actor === event.owner ? "自己" : "对手"}装填${gunLoad.amount}发子弹，当前弹巢共有${gunLoad.bullets}发。`;
  const derived = results.find((candidate): candidate is Extract<typeof candidate, { type: "derived-card-added" }> => candidate.type === "derived-card-added");
  const replaced = results.find((candidate): candidate is Extract<typeof candidate, { type: "derived-card-replaced" }> => candidate.type === "derived-card-replaced");
  const statusResult = results.find((candidate): candidate is Extract<typeof candidate, { type: "status-stacks-updated" }> => candidate.type === "status-stacks-updated");
  const overflow = derived && results.find((candidate): candidate is Extract<typeof candidate, { type: "status-stacks-updated" }> => candidate.type === "status-stacks-updated"
    && candidate.delta > 0 && candidate.actor === derived.actor
    && Boolean(getStatusDefinition(candidate.statusDefinitionId)?.rules.some(statusRule => statusRule.effects.some(effect => effect.type === "add-to-pending-comparison-score"))));
  if (derived && overflow) return `获得一张${suitLabel(derived.suit)}${derived.rank}衍生牌，多余的${overflow.delta}点转化为点数优势。`;
  if (derived) return `获得一张${derived.rank}点衍生牌。`;
  if (replaced) return `最后一张手牌${replaced.oldRank}被替换为${replaced.rank}。`;
  const granted = results.find((candidate): candidate is Extract<typeof candidate, { type: "skill-card-granted" }> => candidate.type === "skill-card-granted");
  if (granted) return `获得一张「${getAbilityDefinition(granted.definitionId)?.name ?? granted.definitionId}」。`;
  if (results.some((candidate) => candidate.type === "draw-pile-rotated")) return "牌堆顶的一张牌已被移至牌堆底。";
  if (statusResult && rule?.triggerNotice) return rule.triggerNotice;
  if (statusResult) {
    const status = getStatusDefinition(statusResult.statusDefinitionId);
    const hasBustRule = status?.rules.some((candidate) => candidate.effects.some((effect) => effect.type === "add-to-pending-bust-limit"));
    const hasComparisonRule = status?.rules.some((candidate) => candidate.effects.some((effect) => effect.type === "add-to-pending-comparison-score"));
    if (hasBustRule) return `本轮公共爆牌上限提高至${after ? getActiveBustLimit(after, statusResult.actor) : 21 + statusResult.stacks}点。`;
    if (hasComparisonRule) return `获得${statusResult.delta}点点数优势。`;
  }
  const dynamic = rule?.effects
    .map((effect) => effectResultNotice(effect, event, events, after))
    .find((notice): notice is string => Boolean(notice));
  const fallback = dynamic ?? rule?.triggerNotice ?? definition.triggerNotice ?? definition.description;
  return fallback.trim().replace(/^技能(?:效果)?[：:]\s*/, "");
}

interface GroupedAbilityNotice {
  owner: "player" | "opponent";
  name: string;
  effects: Set<string>;
}

function formatAbilityNotices(groups: Map<string, GroupedAbilityNotice>, opponentName: string): AbilityNotice[] {
  return [...groups.values()].map(({ owner, name, effects }) => ({
    owner,
    tone: owner === "player" ? "player" : "ai",
    text: `${actorName(owner, opponentName)} · ${name}：${[...effects].join("；")}`
  }));
}

function addAbilityNotice(groups: Map<string, GroupedAbilityNotice>, event: Extract<GameEvent, { type: "ABILITY_TRIGGERED" }>, name: string, effect: string): void {
  const key = `${event.owner}:${event.instanceId}`;
  const group = groups.get(key) ?? { owner: event.owner, name, effects: new Set<string>() };
  group.effects.add(effect.trim().replace(/[。；]+$/, ""));
  groups.set(key, group);
}

/** One notice per ability instance in this transition, retaining its distinct effects. */
export function abilityTriggerNotice(events: readonly GameEvent[], opponentName: string, after?: MatchState): AbilityNotice[] {
  const groups = new Map<string, GroupedAbilityNotice>();
  const resolvedTrigger = events.some((event) => event.type === "TRIGGER_PULLED");
  for (const event of events) {
    if (event.type !== "ABILITY_TRIGGERED") continue;
    const definition = getAbilityDefinition(event.definitionId, undefined, event.level);
    if (!definition || (definition.sourceKind !== "player-skill" && definition.sourceKind !== "ai-skill")) continue;
    const rule = definition.rules.find((candidate) => candidate.id === event.ruleId)
      ?? STATUS_DEFINITIONS.flatMap((status) => status.rules).find((candidate) => candidate.id === event.ruleId);
    if (!shouldNotifyRule(rule)) continue;
    // Pending trigger modifiers are announced when the heartbeat window opens.
    if (resolvedTrigger && modifiesPendingTriggerMisfire(rule)) continue;
    addAbilityNotice(groups, event, definition.name, ruleNotice(event, rule, definition, events, after));
  }
  return formatAbilityNotices(groups, opponentName);
}

export function abilityTriggerNoticesFromFacts(batch: MatchFactBatch, opponentName: string): AbilityNotice[] {
  return abilityTriggerNotice(batch.facts.map(fact => fact.event), opponentName, batch.after);
}

/** Formats deterministic before-trigger previews for the heartbeat window. */
export function pendingTriggerAbilityNotices(preview: PendingTriggerPreview, opponentName: string): AbilityNotice[] {
  const groups = new Map<string, GroupedAbilityNotice>();
  for (const event of preview.events) {
    if (event.type !== "ABILITY_TRIGGERED") continue;
    const definition = getAbilityDefinition(event.definitionId, undefined, event.level);
    if (!definition || (definition.sourceKind !== "player-skill" && definition.sourceKind !== "ai-skill")) continue;
    const rule = definition.rules.find((candidate) => candidate.id === event.ruleId)
      ?? STATUS_DEFINITIONS.flatMap((status) => status.rules).find((candidate) => candidate.id === event.ruleId);
    if (rule?.notify === false || !modifiesPendingTriggerMisfire(rule)) continue;
    addAbilityNotice(groups, event, definition.name, `本轮哑火概率为${Math.round(preview.misfireChance * 100)}%`);
  }
  return formatAbilityNotices(groups, opponentName);
}

export function abilityExpiredNotices(events: readonly GameEvent[]): AbilityNotice[] {
  return events
    .filter((event): event is Extract<GameEvent, { type: "ABILITY_EXPIRED" }> => event.type === "ABILITY_EXPIRED")
    .filter((event) => {
      const definition = getAbilityDefinition(event.definitionId, undefined, event.level);
      // Only the player's finite passive skills need an expiry reminder. A final
      // visible activation already explains trigger exhaustion in this transition.
      return event.owner === "player" && definition?.sourceKind === "player-skill"
        && definition.activation.type !== "action"
        && !events.some((candidate) => candidate.type === "ABILITY_TRIGGERED"
            && candidate.instanceId === event.instanceId
            && candidate.owner === event.owner
            && shouldNotifyRule(definition.rules.find((rule) => rule.id === candidate.ruleId)
              ?? STATUS_DEFINITIONS.flatMap((status) => status.rules).find((rule) => rule.id === candidate.ruleId)));
    })
    .map((event) => ({
      owner: "system",
      tone: "notification",
      text: `${getAbilityDefinition(event.definitionId, undefined, event.level)?.name ?? "被动技能"}的效果已耗尽`
    }));
}

export function abilityExpiredNoticesFromFacts(batch: MatchFactBatch): AbilityNotice[] {
  return abilityExpiredNotices(batch.facts.map(fact => fact.event));
}
