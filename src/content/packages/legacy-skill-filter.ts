// 技术债：旧资源按主流派选取全部技能牌，且原有包必须可继续使用。仅适配这一份文件。
// 内容端修正两个等级的移除、计数、标记和说明，且旧文件退出支持后，删除此适配。
const legacySkillDigest = "97d86ce46542fd5477e635cb704a16611ea5e8ff96b7042d5d3ed999302ab637";

export function upgradeLegacySkillFilter(payload: unknown, digest?: string): unknown {
  if (digest !== legacySkillDigest) return payload;
  // This resource uses the same domain-only filter for removal, counts and slot markers.
  return JSON.parse(JSON.stringify(payload, (key, value) => {
    if (key === "filter" && value?.primaryDomains && !value.activation) return { ...value, activation: "action" };
    if ((key === "description" || key === "usage") && typeof value === "string") {
      return value.replace("所有技能牌", "所有主动技能牌").replace("主动与被动牌均没收", "只没收主动技能牌");
    }
    return value;
  }));
}
