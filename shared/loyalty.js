export const POINTS_PER_DELIVERED_ORDER = 200;
export const POINTS_PER_REWARD = 1000;
export const RUPEES_PER_REWARD = 100;

export function isValidPointsRedemption(points) {
  return Number.isSafeInteger(points) && points >= 0 && points % POINTS_PER_REWARD === 0;
}

export function getRedeemablePoints(balance, orderTotal) {
  const available = Number(balance);
  const total = Number(orderTotal);
  if (!Number.isFinite(available) || !Number.isFinite(total) || available <= 0 || total <= 0) return 0;
  return Math.max(
    0,
    Math.min(
      Math.floor(available / POINTS_PER_REWARD) * POINTS_PER_REWARD,
      Math.floor(total / RUPEES_PER_REWARD) * POINTS_PER_REWARD
    )
  );
}

export function getLoyaltyDiscountRupees(points) {
  return isValidPointsRedemption(points) ? (points / POINTS_PER_REWARD) * RUPEES_PER_REWARD : 0;
}

export function getLoyaltyCreditRupees(points) {
  const balance = Math.max(0, Number(points) || 0);
  return Math.floor(balance / POINTS_PER_REWARD) * RUPEES_PER_REWARD;
}
