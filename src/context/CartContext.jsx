import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { isValidPointsRedemption } from "../../shared/loyalty.js";

const CartContext = createContext(null);
const STORAGE_KEY = "casewall_cart_v2"; // bumped: v1 items lack variantId and would be stale
const COUPON_KEY = "casewall_coupon_v1";
const LOYALTY_KEY = "casewall_loyalty_redemption_v1";

function loadLoyaltyPoints() {
  try {
    const points = Number(localStorage.getItem(LOYALTY_KEY));
    return isValidPointsRedemption(points) && points > 0 ? points : 0;
  } catch {
    return 0;
  }
}

function loadCart() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function loadCoupon() {
  try {
    const raw = localStorage.getItem(COUPON_KEY);
    if (!raw) return { code: "", discount: 0 };
    const parsed = JSON.parse(raw);
    return {
      code: typeof parsed.code === "string" ? parsed.code : "",
      discount: Number(parsed.discount) || 0,
    };
  } catch {
    return { code: "", discount: 0 };
  }
}

function cartKey(productId, variantId) {
  return `${productId}::${variantId || "_legacy"}`;
}

// NOTE: prices shown here are for display only. The real price used for
// payment is always re-fetched from Firestore on the server when the order
// is created — the cart/localStorage is never trusted for the amount charged.
export function CartProvider({ children }) {
  const [items, setItems] = useState(loadCart);
  const [coupon, setCoupon] = useState(loadCoupon);
  const [loyaltyPointsToRedeem, setLoyaltyPointsToRedeem] = useState(loadLoyaltyPoints);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(items));
    } catch {
      // storage may be unavailable (private browsing etc.) — fail silently
    }
  }, [items]);

  useEffect(() => {
    try {
      localStorage.setItem(COUPON_KEY, JSON.stringify(coupon));
    } catch {
      // storage may be unavailable (private browsing etc.) — fail silently
    }
  }, [coupon]);

  useEffect(() => {
    try {
      localStorage.setItem(LOYALTY_KEY, String(loyaltyPointsToRedeem));
    } catch {
      // storage may be unavailable (private browsing etc.) — fail silently
    }
  }, [loyaltyPointsToRedeem]);

  // `product` = the parent product doc ({ id, name, currency, ... })
  // `variant` = the specific variant ({ id, model, color, price, stock, imageUrls, ... })
  //             — for old flat products with no variants subcollection, pass
  //             { id: "_legacy", model: product.model, color: null, price: product.price, imageUrls: product.imageUrls }
  function addItem(product, variant, qty = 1) {
    const key = cartKey(product.id, variant.id);
    setCoupon({ code: "", discount: 0 });
    setItems((prev) => {
      const existing = prev.find((i) => i.key === key);
      if (existing) {
        return prev.map((i) => (i.key === key ? { ...i, qty: i.qty + qty } : i));
      }
      return [
        ...prev,
        {
          key,
          productId: product.id,
          variantId: variant.id,
          name: product.name,
          model: variant.model,
          color: variant.color || null,
          price: variant.price,
          currency: product.currency || "INR",
          image:
            (Array.isArray(variant.imageUrls) && variant.imageUrls[0]) ||
            (Array.isArray(product.imageUrls) && product.imageUrls[0]) ||
            product.imageUrl,
          qty,
        },
      ];
    });
  }

  function removeItem(productId, variantId) {
    const key = cartKey(productId, variantId);
    setCoupon({ code: "", discount: 0 });
    setItems((prev) => prev.filter((i) => i.key !== key));
  }

  function updateQty(productId, variantId, qty) {
    const key = cartKey(productId, variantId);
    if (qty <= 0) return removeItem(productId, variantId);
    setCoupon({ code: "", discount: 0 });
    setItems((prev) => prev.map((i) => (i.key === key ? { ...i, qty } : i)));
  }

  function clearCart() {
    setItems([]);
    setCoupon({ code: "", discount: 0 });
    setLoyaltyPointsToRedeem(0);
  }

  const setLoyaltyRedemption = useCallback((points) => {
    const value = Number(points);
    setLoyaltyPointsToRedeem(isValidPointsRedemption(value) && value > 0 ? value : 0);
  }, []);

  function setCouponCode(code, discount = 0) {
    setCoupon({
      code: String(code || "").trim(),
      discount: Number(discount) || 0,
    });
  }

  function clearCoupon() {
    setCoupon({ code: "", discount: 0 });
  }

  const count = useMemo(() => items.reduce((sum, i) => sum + i.qty, 0), [items]);
  const subtotal = useMemo(
    () => items.reduce((sum, i) => sum + (Number(i.price) || 0) * i.qty, 0),
    [items]
  );

  const value = {
    items,
    addItem,
    removeItem,
    updateQty,
    clearCart,
    clearCoupon,
    setLoyaltyRedemption,
    setCouponCode,
    count,
    subtotal,
    couponCode: coupon.code,
    couponDiscount: coupon.discount,
    loyaltyPointsToRedeem,
  };
  return <CartContext.Provider value={value}>{children}</CartContext.Provider>;
}

export function useCart() {
  const ctx = useContext(CartContext);
  if (!ctx) throw new Error("useCart must be used inside a CartProvider");
  return ctx;
}