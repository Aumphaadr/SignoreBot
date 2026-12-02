import type { ChannelReward, Command, PeriodicEvent, Reward } from "../../api";

// Первый пункт задаёт порядок при первом открытии раздела.
export const commandSortOptions = [
  ["name", "По названию"], ["newest", "Сначала новые"], ["oldest", "Сначала старые"], ["original", "Исходный порядок"],
] as const;
export const rewardSortOptions = [
  ["cheapest", "Сначала дешёвые"], ["priciest", "Сначала дорогие"], ["name", "По названию"], ["original", "Исходный порядок"],
] as const;
export const periodicSortOptions = [
  ["original", "Исходный порядок"], ["name", "По названию"], ["frequent", "Сначала частые"], ["infrequent", "Сначала редкие"],
] as const;

const byName = new Intl.Collator("ru", { numeric: true, sensitivity: "base" }).compare;

export function sortCommands(commands: readonly Command[], order: typeof commandSortOptions[number][0]) {
  if (order === "original") return commands;
  if (order === "name") return [...commands].sort((a, b) => byName(a.name, b.name));
  const direction = order === "newest" ? -1 : 1;
  return [...commands].sort((a, b) => direction * (Date.parse(a.createdAt) - Date.parse(b.createdAt)));
}

type RewardOrder = typeof rewardSortOptions[number][0];
type RewardSortKey = { id: string; title: string; cost?: number };

function compareRewards(a: RewardSortKey, b: RewardSortKey, order: Exclude<RewardOrder, "original">) {
  if (order !== "name" && a.cost !== b.cost) {
    if (a.cost === undefined) return 1;
    if (b.cost === undefined) return -1;
    return order === "cheapest" ? a.cost - b.cost : b.cost - a.cost;
  }
  return byName(a.title, b.title) || a.id.localeCompare(b.id);
}

export function sortedRewardCards(reactions: readonly Reward[], channelById: ReadonlyMap<string, ChannelReward>, order: RewardOrder) {
  const cards = reactions.map((reaction) => {
    const info = channelById.get(reaction.rewardId);
    return { reaction, info, id: reaction.id, title: reaction.rewardTitle, cost: info?.cost };
  });
  return order === "original" ? cards : cards.sort((a, b) => compareRewards(a, b, order));
}

export function availableRewards(channel: readonly ChannelReward[], reactions: readonly Reward[]) {
  const configured = new Set(reactions.map((r) => r.rewardId));
  return channel.filter((r) => !configured.has(r.id)).sort((a, b) => compareRewards(a, b, "cheapest"));
}

export function sortPeriodicEvents(events: readonly PeriodicEvent[], order: typeof periodicSortOptions[number][0]) {
  if (order === "original") return events;
  if (order === "name") return [...events].sort((a, b) => byName(a.name, b.name));
  const direction = order === "frequent" ? 1 : -1;
  return [...events].sort((a, b) => direction * (a.intervalSec - b.intervalSec) || byName(a.name, b.name));
}
