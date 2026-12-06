import { createHash } from "node:crypto";
import {
  POINTS_PER_DELIVERED_ORDER,
  POINTS_PER_REWARD,
  RUPEES_PER_REWARD,
  getLoyaltyCreditRupees,
} from "../../shared/loyalty.js";

export function loyaltySummaryRefFor(db, uid) {
  return db.collection("users").doc(uid).collection("loyalty").doc("summary");
}

export function loyaltyTransactionRefFor(db, uid, orderId, type) {
  const key = createHash("sha256").update(String(orderId)).digest("hex");
  return db.collection("users").doc(uid).collection("loyaltyTransactions").doc(`${type}_${key}`);
}

async function getOrdersFor(db, field, value) {
  const orders = [];
  let query = db.collection("orders").where(field, "==", value).limit(200);
  while (true) {
    const snapshot = await query.get();
    orders.push(...snapshot.docs);
    if (snapshot.size < 200) break;
    query = query.startAfter(snapshot.docs[snapshot.docs.length - 1]);
  }
  return orders;
}

async function awardDeliveredOrder(db, uid, orderDoc) {
  const order = orderDoc.data();
  if (order.status !== "delivered" || (order.uid && order.uid !== uid)) return;

  const summaryRef = loyaltySummaryRefFor(db, uid);
  const earnedRef = loyaltyTransactionRefFor(db, uid, orderDoc.id, "earned");
  await db.runTransaction(async (tx) => {
    const [earnedSnap, summarySnap] = await Promise.all([tx.get(earnedRef), tx.get(summaryRef)]);
    if (earnedSnap.exists) return;

    const summary = summarySnap.data() || {};
    tx.set(earnedRef, {
      type: "earned",
      points: POINTS_PER_DELIVERED_ORDER,
      orderId: orderDoc.id,
      createdAt: new Date().toISOString(),
    });
    tx.set(summaryRef, {
      pointsBalance: (Number(summary.pointsBalance) || 0) + POINTS_PER_DELIVERED_ORDER,
      lifetimeEarnedPoints: (Number(summary.lifetimeEarnedPoints) || 0) + POINTS_PER_DELIVERED_ORDER,
      lifetimeRedeemedPoints: Number(summary.lifetimeRedeemedPoints) || 0,
      updatedAt: new Date().toISOString(),
    }, { merge: true });
  });
}

export async function getLoyaltyAccount(db, user) {
  const queries = [getOrdersFor(db, "uid", user.uid)];
  if (user.email && user.emailVerified) {
    queries.push(getOrdersFor(db, "contact.email", user.email));
  }
  const snapshots = await Promise.all(queries);
  const deliveredById = new Map();
  for (const docs of snapshots) {
    for (const orderDoc of docs) {
      const order = orderDoc.data();
      if (order.status === "delivered" && (!order.uid || order.uid === user.uid)) {
        deliveredById.set(orderDoc.id, orderDoc);
      }
    }
  }

  for (const orderDoc of deliveredById.values()) {
    await awardDeliveredOrder(db, user.uid, orderDoc);
  }

  const summaryRef = loyaltySummaryRefFor(db, user.uid);
  const transactionsRef = db.collection("users").doc(user.uid).collection("loyaltyTransactions");
  const [summarySnap, transactionsSnap] = await Promise.all([
    summaryRef.get(),
    transactionsRef.orderBy("createdAt", "desc").limit(20).get(),
  ]);
  const summary = summarySnap.data() || {};
  const pointsBalance = Math.max(0, Number(summary.pointsBalance) || 0);

  return {
    pointsBalance,
    creditRupees: getLoyaltyCreditRupees(pointsBalance),
    pointsPerDeliveredOrder: POINTS_PER_DELIVERED_ORDER,
    pointsPerReward: POINTS_PER_REWARD,
    rupeesPerReward: RUPEES_PER_REWARD,
    lifetimeEarnedPoints: Number(summary.lifetimeEarnedPoints) || 0,
    lifetimeRedeemedPoints: Number(summary.lifetimeRedeemedPoints) || 0,
    eligibleDeliveredOrders: deliveredById.size,
    transactions: transactionsSnap.docs.map((doc) => ({ id: doc.id, ...doc.data() })),
  };
}

export async function refundCancelledOrderPoints(db, orderId) {
  const orderRef = db.collection("orders").doc(orderId);
  return db.runTransaction(async (tx) => {
    const orderSnap = await tx.get(orderRef);
    if (!orderSnap.exists) return false;
    const order = orderSnap.data();
    const points = Number(order.loyaltyPointsRedeemed) || 0;
    if (order.status !== "cancelled" || points <= 0 || order.loyaltyPointsRefunded) return false;

    const uid = order.uid;
    if (!uid) return false;
    const summaryRef = loyaltySummaryRefFor(db, uid);
    const refundRef = loyaltyTransactionRefFor(db, uid, orderId, "refund");
    const [summarySnap, refundSnap] = await Promise.all([tx.get(summaryRef), tx.get(refundRef)]);
    if (!refundSnap.exists) {
      const summary = summarySnap.data() || {};
      tx.set(refundRef, {
        type: "refund",
        points,
        orderId,
        createdAt: new Date().toISOString(),
      });
      tx.set(summaryRef, {
        pointsBalance: (Number(summary.pointsBalance) || 0) + points,
        lifetimeEarnedPoints: Number(summary.lifetimeEarnedPoints) || 0,
        lifetimeRedeemedPoints: Math.max(0, (Number(summary.lifetimeRedeemedPoints) || 0) - points),
        updatedAt: new Date().toISOString(),
      }, { merge: true });
    }
    tx.update(orderRef, { loyaltyPointsRefunded: true });
    return true;
  });
}
