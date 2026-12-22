// Which offers count as "Offers Made". One rule, used by the legend, the Offers Log header, the map layer and the
// server regression test (tests/server-regress.mjs imports this file directly). No imports: keep it standalone.
//
// An offer is "made" once it was actually communicated to the seller: sent by email, text or mail, or logged as a
// verbal offer. The server stamps that moment as sentAt and never clears it, so a sent offer that is later countered,
// declined or withdrawn still counts, and it counts once. Drafts, generated estimates and offers recorded but not
// sent stay in the Offers Log and are never counted.
export interface OfferLike { status: string; sentAt?: string | null }

export const isOfferMade = (o: OfferLike) => !!o.sentAt;

export function offerCounts(list: OfferLike[]) {
  const made = list.filter(isOfferMade).length;
  return { total: list.length, made, drafts: list.filter((o) => o.status === 'draft').length, notSent: list.length - made };
}

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
