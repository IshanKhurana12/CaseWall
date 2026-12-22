import { createHash, randomBytes } from "node:crypto";
import { isValidEmail, isValidIndianMobile } from "../shared/contactValidation.js";
import { getAdminDb } from "./_lib/firebaseAdmin.js";
import { createCashfreeOrder, isCashfreeProduction } from "./_lib/cashfree.js";
import { getDiscountForCart } from "./_lib/discounts.js";
import { InvalidTokenError, cleanAddress, getUserFromRequest, upsertAddress } from "./_lib/auth.js";
import {
  POINTS_PER_REWARD,
  getRedeemablePoints,
  getLoyaltyDiscountRupees,
  isValidPointsRedemption,
} from "../shared/loyalty.js";
import {
  loyaltySummaryRefFor,
  loyaltyTransactionRefFor,
  refundCancelledOrderPoints,
} from "./_lib/loyalty.js";

const RESERVATION_MINUTES = 15;

// Resolve "variant" for a cart item — a real variant doc if the product has
// variants, otherwise the product doc itself acts as the (legacy) variant.
// This is what lets old flat products keep working with zero migration.
async function resolveVariant(tx, db, productRef, requestedVariantId) {
  const productSnap = await tx.get(productRef);
  if (!productSnap.exists) throw new Error("A product in your cart is no longer available.");
  const product = productSnap.data();

  if (!requestedVariantId || requestedVariantId === "_legacy") {
    return {
      product,
      variantRef: productRef,
      variant: {
        price: product.price,
        stock: product.stock,
        reservedStock: product.reservedStock || 0,
        model: product.model || null,
        color: null,
        active: product.inStock === false ? false : true,
      },
    };
  }

  const variantRef = productRef.collection("variants").doc(requestedVariantId);
  const variantSnap = await tx.get(variantRef);
  if (!variantSnap.exists) throw new Error("A product in your cart is no longer available.");
  return { product, variantRef, variant: variantSnap.data() };
}

export default async function handler(req, res) {
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  try {
    const {
      items,
      contact,
      address,
      couponCode,
      paymentMethod = "PREPAID",
      saveAddress = false,
      loyaltyPointsToRedeem = 0,
    } = req.body || {};

    // Optional: a signed-in customer's order is linked to their account.
    // Guests (no token) can still check out.
    let user = null;
    try {
      user = await getUserFromRequest(req);
    } catch (err) {
      if (err instanceof InvalidTokenError) {
        return res.status(401).json({ error: "Your sign-in has expired. Please sign in again or refresh the page." });
      }
      throw err;
    }
    // Signed-in customers: confirmation and tracking always go to their
    // verified Google email (checkout doesn't ask for one).
    if (user?.email && contact && typeof contact === "object") contact.email = user.email;
    const normalizedPaymentMethod = String(paymentMethod).trim().toUpperCase();
    if (!["PREPAID", "COD"].includes(normalizedPaymentMethod)) {
      return res.status(400).json({ error: "Unsupported payment method." });
    }
    const requestedLoyaltyPoints = Number(loyaltyPointsToRedeem);
    if (
      !isValidPointsRedemption(requestedLoyaltyPoints)
    ) {
      return res.status(400).json({ error: `Loyalty points must be redeemed in blocks of ${POINTS_PER_REWARD}.` });
    }
    if (requestedLoyaltyPoints > 0 && !user) {
      return res.status(400).json({ error: "Sign in to redeem loyalty points." });
    }

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ error: "Cart is empty." });
    }
    if (items.length > 50) {
      return res.status(400).json({ error: "Too many items in one order." });
    }
    if (!String(contact?.name || "").trim() || !isValidIndianMobile(contact?.phone)) {
      return res.status(400).json({ error: "Please provide a valid name and 10-digit Indian mobile number starting with 6, 7, 8 or 9." });
    }
    if (!isValidEmail(contact?.email)) {
      return res.status(400).json({ error: "Please provide a valid email address." });
    }
    if (!address?.line1 || !address?.city || !address?.state || !/^\d{6}$/.test(String(address.pincode))) {
      return res.status(400).json({ error: "Please provide a complete, valid address." });
    }

    const db = getAdminDb();
    let activeDiscount = null;
    let discountAmount = 0;

    if (typeof couponCode === "string" && couponCode.trim()) {
      const normalizedCode = couponCode.trim().toUpperCase();
      const discountSnap = await db.collection("discounts").where("code", "==", normalizedCode).limit(1).get();
      if (discountSnap.empty) {
        return res.status(400).json({ error: "This coupon is invalid or not available right now." });
      }
      activeDiscount = discountSnap.docs[0].data();
      if (activeDiscount.active === false) {
        return res.status(400).json({ error: "This coupon is no longer active." });
      }
    }

    // Normalize requested items. variantId is optional — missing/"_legacy"
    // means "old flat product, no variant subcollection".
    const requested = items
      .map((raw) => {
        const productId = String(raw.productId || "");
        const variantId = raw.variantId ? String(raw.variantId) : "_legacy";
        const qty = Math.max(1, Math.min(20, parseInt(raw.qty, 10) || 1));
        // Plain ids only — a "/" would let a client point at a different
        // Firestore path.
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(productId) || !/^[A-Za-z0-9_-]{1,128}$/.test(variantId)) return null;
        return { productId, variantId, qty };
      })
      .filter(Boolean);

    if (requested.length === 0) return res.status(400).json({ error: "No valid items in cart." });

    const orderRef = db.collection("orders").doc();
    const orderId = orderRef.id;
    const guestCancelToken = user ? null : randomBytes(32).toString("base64url");
    const guestCancelTokenRef = guestCancelToken
      ? db.collection("orderCancellationTokens").doc(orderId)
      : null;
    const reservationUntil = new Date(Date.now() + RESERVATION_MINUTES * 60 * 1000).toISOString();

    // Reserve stock and create order document atomically.
    // Firestore stores amounts in RUPEES. The paise versions are kept for
    // the API response below (unchanged behavior).
    const {
      resolvedItems,
      itemsAmountPaise,
      shippingPaise,
      totalAmountPaise,
      paymentAmountPaise,
      codAmountPaise,
      grandTotalPaise,
      loyaltyDiscountPaise,
    } = await db.runTransaction(async (tx) => {
      let itemsAmountRupees = 0;
      const resolved = [];
      // key = variantRef.path → { variantRef, currentReserved, reserveQty }
      const stockUpdates = new Map();

      // PASS 1: all reads. Firestore transactions require every tx.get()
      // to happen before any tx.set()/tx.update().
      const productsById = new Map();
      for (const it of requested) {
        const productRef = db.collection("products").doc(it.productId);
        const { product, variantRef, variant } = await resolveVariant(tx, db, productRef, it.variantId);

        if (variant.active === false) throw new Error(`"${product.name}" is no longer available.`);
        productsById.set(it.productId, { id: it.productId, ...product });

        const price = Number(variant.price);
        if (!price || price <= 0) throw new Error(`"${product.name}" doesn't have a valid price.`);

        const label = variant.model
          ? `${product.name} (${variant.model}${variant.color ? ` - ${variant.color}` : ""})`
          : product.name;

        if (typeof variant.stock !== "number") throw new Error(`"${label}" has no stock configured.`);

        const key = variantRef.path;
        const already = stockUpdates.get(key);
        const currentReserved = already ? already.currentReserved : (variant.reservedStock || 0);
        const pendingReserve = already ? already.reserveQty : 0;
        const available = variant.stock - currentReserved - pendingReserve;

        if (available <= 0) throw new Error(`"${label}" is out of stock.`);
        if (it.qty > available) throw new Error(`Only ${available} unit(s) of "${label}" are available.`);

        if (already) {
          already.reserveQty += it.qty;
        } else {
          stockUpdates.set(key, {
            variantRef,
            currentReserved,
            reserveQty: it.qty,
          });
        }

        itemsAmountRupees += price * it.qty;
        const resolvedItem = {
          productId: it.productId,
          variantId: it.variantId, // "_legacy" for old flat products
          name: label,
          model: variant.model || null,
          color: variant.color || null,
          price,
          qty: it.qty,
          // Thumbnail for order history.
          image:
            (Array.isArray(variant.imageUrls) && variant.imageUrls[0]) ||
            (Array.isArray(product.imageUrls) && product.imageUrls[0]) ||
            product.imageUrl ||
            null,
        };
        // Only attach these if the product actually has them — don't
        // write hsnCode/gstRate as null/undefined for products that
        // don't have them set.
        if (product.hsnCode) resolvedItem.hsnCode = String(product.hsnCode);
        if (product.gstRate != null && product.gstRate !== "") resolvedItem.gstRate = Number(product.gstRate);
        resolved.push(resolvedItem);
      }

      if (resolved.length === 0) throw new Error("No valid items in cart.");

      if (activeDiscount) {
        const rule = getDiscountForCart({ items: resolved.map((item) => ({ ...item, price: item.price })), products: Array.from(productsById.values()), discount: activeDiscount });
        if (!rule.valid) {
          throw new Error(rule.reason || "This coupon cannot be used for your cart yet.");
        }
        discountAmount = Number(rule.discountAmount) || 0;
      }

      const SHIPPING_RATE_RUPEES = Number(process.env.SHIPPING_RATE_RUPEES || 80);
      const SHIPPING_FREE_THRESHOLD_RUPEES = Number(process.env.SHIPPING_FREE_THRESHOLD_RUPEES || 500);
      const discountedItemsAmount = Math.max(0, itemsAmountRupees - discountAmount);
      const shippingRupees = discountedItemsAmount >= SHIPPING_FREE_THRESHOLD_RUPEES ? 0 : SHIPPING_RATE_RUPEES;

      // Check and reserve points before any transaction writes. Redemption
      // is stored as a reservation until this order is paid or cancelled.
      let loyaltyDiscountRupees = 0;
      if (requestedLoyaltyPoints > 0) {
        const summaryRef = loyaltySummaryRefFor(db, user.uid);
        const redemptionRef = loyaltyTransactionRefFor(db, user.uid, orderId, "redeemed");
        const [summarySnap, redemptionSnap] = await Promise.all([
          tx.get(summaryRef),
          tx.get(redemptionRef),
        ]);
        if (redemptionSnap.exists) throw new Error("Loyalty points are already reserved for this order.");

        const balance = Math.max(0, Number(summarySnap.data()?.pointsBalance) || 0);
        if (balance < requestedLoyaltyPoints) {
          throw new Error("Your available loyalty points changed. Please refresh your cart.");
        }
        const maximumRedeemable = getRedeemablePoints(
          balance,
          Math.max(0, itemsAmountRupees - discountAmount) + shippingRupees
        );
        if (requestedLoyaltyPoints > maximumRedeemable) {
          throw new Error("This order total is too low for the selected loyalty points.");
        }
        loyaltyDiscountRupees = getLoyaltyDiscountRupees(requestedLoyaltyPoints);
        tx.set(redemptionRef, {
          type: "redeemed",
          points: requestedLoyaltyPoints,
          orderId,
          createdAt: new Date().toISOString(),
        });
        tx.set(summaryRef, {
          pointsBalance: balance - requestedLoyaltyPoints,
          lifetimeEarnedPoints: Number(summarySnap.data()?.lifetimeEarnedPoints) || 0,
          lifetimeRedeemedPoints: (Number(summarySnap.data()?.lifetimeRedeemedPoints) || 0) + requestedLoyaltyPoints,
          updatedAt: new Date().toISOString(),
        }, { merge: true });
      }

      // PASS 2: all writes. No further reads allowed.
      // Holds stock via reservedStock instead of decrementing stock directly,
      // so `stock` only drops on confirmed payment and an expiry/cancel just
      // undoes the hold rather than needing to "add back" a possibly-stale number.
      for (const { variantRef, currentReserved, reserveQty } of stockUpdates.values()) {
        tx.update(variantRef, { reservedStock: currentReserved + reserveQty });
      }

      // Rounded rupee values — these are what get stored in Firestore.
      // `amount` is (and remains) the ORDER VALUE: items - discount + shipping.
      // It is NOT the grand total the customer ultimately pays for COD orders
      // (that's `grandTotal`, added below) — shiprocket.js and the Shadowfax
      // admin route both read `amount`/`itemsAmount` expecting order value,
      // so its meaning is intentionally left unchanged here.
      const itemsAmountRupeesRounded = Math.round(itemsAmountRupees * 100) / 100;
      const discountAmountRounded = Math.round(discountAmount * 100) / 100;
      const shippingRupeesRounded = Math.round(shippingRupees * 100) / 100;
      const loyaltyDiscountRupeesRounded = Math.round(loyaltyDiscountRupees * 100) / 100;
      const totalRupeesRounded = Math.max(
        0,
        Math.round((itemsAmountRupeesRounded - discountAmountRounded - loyaltyDiscountRupeesRounded + shippingRupeesRounded) * 100) / 100
      );

      // Paise versions — only used for the API response, same as before.
      const itemsAmountPaiseLocal = Math.round(itemsAmountRupeesRounded * 100);
      const discountAmountPaiseLocal = Math.round(discountAmountRounded * 100);
      const shippingPaiseLocal = Math.round(shippingRupeesRounded * 100);
      const loyaltyDiscountPaiseLocal = Math.round(loyaltyDiscountRupeesRounded * 100);
      const totalPaiseLocal = Math.max(0, itemsAmountPaiseLocal - discountAmountPaiseLocal + shippingPaiseLocal - loyaltyDiscountPaiseLocal);
      const totalRupeesLocal = totalPaiseLocal / 100; // order value, same number as totalRupeesRounded

      // COD handling fee: a flat charge collected ONLINE upfront when COD is
      // chosen. The full order value remains due on delivery (unlike the old
      // "advance" model, where a portion of the order value itself was
      // collected online and the remainder was due on delivery).
      const codHandlingFeeRupees = Number(process.env.COD_HANDLING_FEE_RUPEES || 50);

      const paymentRupees = normalizedPaymentMethod === "COD"
        ? Math.max(0, codHandlingFeeRupees) // fee only, charged online now
        : totalRupeesLocal;                  // full order value, charged online

      const codDueRupees = normalizedPaymentMethod === "COD"
        ? totalRupeesLocal // full order value, due on delivery
        : 0;

      // What the customer pays in total across both legs (online + on
      // delivery). Only used for display/records — no other file reads this.
      const grandTotalRupeesLocal = normalizedPaymentMethod === "COD"
        ? totalRupeesLocal + codHandlingFeeRupees
        : totalRupeesLocal;
      const grandTotalRupeesRounded = Math.round(grandTotalRupeesLocal * 100) / 100;

      tx.set(orderRef, {
        uid: user?.uid || null,
        items: resolved,
        contact: {
          name: String(contact.name).slice(0, 120),
          phone: String(contact.phone),
          email: String(contact.email).trim().toLowerCase().slice(0, 254),
        },
        address: {
          line1: String(address.line1).slice(0, 300),
          line2: address.line2 ? String(address.line2).slice(0, 300) : null,
          city: String(address.city).slice(0, 100),
          state: String(address.state).slice(0, 100),
          pincode: String(address.pincode),
        },
        // Stored in RUPEES (not paise). `amount` = order value (unchanged meaning).
        amount: totalRupeesRounded,
        itemsAmount: itemsAmountRupeesRounded,
        discountAmount: discountAmountRounded,
        loyaltyDiscountAmount: loyaltyDiscountRupeesRounded,
        loyaltyPointsRedeemed: requestedLoyaltyPoints,
        loyaltyPointsRefunded: false,
        shippingAmount: shippingRupeesRounded,
        couponCode: activeDiscount ? String(activeDiscount.code).toUpperCase() : null,
        paymentMethod: normalizedPaymentMethod,
        // paymentAmount = what's charged online right now (fee-only for COD).
        paymentAmount: Math.round(paymentRupees * 100) / 100,
        // codAmount = what's due on delivery (full order value for COD).
        codAmount: Math.round(codDueRupees * 100) / 100,
        // COD handling fee, stored explicitly (0 for prepaid orders).
        codHandlingFee: normalizedPaymentMethod === "COD" ? Math.round(codHandlingFeeRupees * 100) / 100 : 0,
        // Kept for backward compatibility with anything still reading this —
        // now equal to paymentAmount (the fee) rather than a partial advance.
        codAdvanceAmount: normalizedPaymentMethod === "COD" ? Math.round(paymentRupees * 100) / 100 : 0,
        // Total the customer pays overall (online + on delivery). Display/records only.
        grandTotal: grandTotalRupeesRounded,
        currency: "INR",
        status: "reserved",
        reservedUntil: reservationUntil,
        nonRefundable: true,
        replacementOnly: true,
        createdAt: new Date().toISOString(),
      });
      if (guestCancelTokenRef) {
        tx.set(guestCancelTokenRef, {
          tokenHash: createHash("sha256").update(guestCancelToken).digest("hex"),
        });
      }

      return {
        resolvedItems: resolved,
        itemsAmountPaise: itemsAmountPaiseLocal,
        discountAmountPaise: discountAmountPaiseLocal,
        shippingPaise: shippingPaiseLocal,
        totalAmountPaise: Math.max(0, totalPaiseLocal),
        paymentAmountPaise: Math.max(0, Math.round(paymentRupees * 100)),
        codAmountPaise: Math.max(0, Math.round(codDueRupees * 100)),
        grandTotalPaise: Math.max(0, Math.round(grandTotalRupeesRounded * 100)),
        loyaltyDiscountPaise: loyaltyDiscountPaiseLocal,
      };
    });

    // Create the Cashfree order (same id as ours); if it fails, restore stock and cancel.
    const siteOrigin = (process.env.SITE_ORIGIN || `https://${req.headers.host}`).replace(/\/$/, "");
    let cashfreeOrder;
    try {
      cashfreeOrder = await createCashfreeOrder({
        orderId,
        amount: paymentAmountPaise / 100,
        customer: {
          id: user?.uid || `guest_${contact.phone}`,
          name: String(contact.name).slice(0, 100),
          email: String(contact.email),
          phone: String(contact.phone),
        },
        // Used when a payment method redirects away (some netbanking/UPI
        // flows); the order page re-verifies with the server on arrival.
        returnUrl: `${siteOrigin}/order/${orderId}?verify=1`,
        notifyUrl: `${siteOrigin}/api/cashfree-webhook`,
        // Close the payment window right after our stock hold ends (Cashfree
        // needs at least 15 minutes). A payment that still lands late is
        // confirmed normally by confirmPaidOrder.
        expiresAt: new Date(Date.now() + (RESERVATION_MINUTES + 1) * 60 * 1000).toISOString(),
      });
    } catch (cfErr) {
      console.error("Cashfree order creation failed, rolling back reservation:", cfErr, cfErr.details);
      try {
        await db.runTransaction(async (tx) => {
          const orderSnap = await tx.get(orderRef);
          if (!orderSnap.exists) return;
          const orderDoc = orderSnap.data();
          for (const it of orderDoc.items || []) {
            const productRef = db.collection("products").doc(it.productId);
            const variantRef =
              !it.variantId || it.variantId === "_legacy"
                ? productRef
                : productRef.collection("variants").doc(it.variantId);
            const variantSnap = await tx.get(variantRef);
            if (!variantSnap.exists) continue;
            const variant = variantSnap.data();
            tx.update(variantRef, { reservedStock: Math.max(0, (variant.reservedStock || 0) - (it.qty || 0)) });
          }
          tx.update(orderRef, { status: "cancelled", cancelledAt: new Date().toISOString(), cancelledReason: "payment_order_creation_failed" });
        });
        await refundCancelledOrderPoints(db, orderId);
      } catch (compErr) {
        console.error("Failed to compensate after payment order creation failure:", compErr);
      }
      return res.status(500).json({ error: "Could not create payment order. Please try again." });
    }

    try {
      await orderRef.update({ cashfreeOrderId: cashfreeOrder.order_id, cfOrderId: String(cashfreeOrder.cf_order_id) });
    } catch (uErr) {
      console.error("Failed to update order with cashfree id:", uErr);
    }

    // Save a new address to the customer's account. Never blocks the order.
    if (user && saveAddress) {
      try {
        await upsertAddress(db, user.uid, cleanAddress({ ...address, name: contact.name, phone: contact.phone, label: address.label }));
      } catch (addrErr) {
        console.warn("Could not save address for", user.uid, addrErr.message);
      }
    }

    return res.status(200).json({
      orderId,
      ...(guestCancelToken ? { cancellationToken: guestCancelToken } : {}),
      paymentSessionId: cashfreeOrder.payment_session_id,
      amount: paymentAmountPaise,
      paymentAmount: paymentAmountPaise,
      codAmount: codAmountPaise,
      itemsAmount: itemsAmountPaise,
      shippingAmount: shippingPaise,
      grandTotal: grandTotalPaise,
      loyaltyPointsRedeemed: requestedLoyaltyPoints,
      loyaltyDiscountAmount: loyaltyDiscountPaise / 100,
      currency: "INR",
      cashfreeMode: isCashfreeProduction() ? "production" : "sandbox",
      reservedUntil: reservationUntil,
    });
  } catch (err) {
    console.error("create-order error:", err);
    return res.status(500).json({ error: err.message || "Could not create your order. Please try again in a moment." });
  }
}