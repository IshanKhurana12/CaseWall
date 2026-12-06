import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../context/AuthContext";
import { useCart } from "../context/CartContext";
import useSeo from "../hooks/useSeo";
import Footer from "./Footer";
import SignInButton from "./SignInButton";
import "../siteChrome.css";
import { POINTS_PER_REWARD } from "../../shared/loyalty.js";

function formatINR(value) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: 0 }).format(
    Number(value) || 0
  );
}

function useLoyaltySummary() {
  const { user, ready, authFetch } = useAuth();
  const [loyalty, setLoyalty] = useState(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!ready || !user) {
      setLoyalty(null);
      setError("");
      return undefined;
    }
    let cancelled = false;
    authFetch("/api/account?view=loyalty")
      .then(({ loyalty: result }) => !cancelled && setLoyalty(result))
      .catch((err) => !cancelled && setError(err.message));
    return () => {
      cancelled = true;
    };
  }, [ready, user, authFetch]);

  return { user, ready, loyalty, error };
}

export function LoyaltyBalanceCard() {
  const { user, loyalty, error } = useLoyaltySummary();
  if (!user) return null;

  return (
    <section className="loyalty-balance-card card-panel" aria-label="CW Points">
      <div>
        <p className="loyalty-eyebrow">CW Points</p>
        {error ? (
          <p className="form-error">{error}</p>
        ) : loyalty ? (
          <p className="loyalty-balance">
            {loyalty.pointsBalance.toLocaleString("en-IN")} points
            <span>{formatINR(loyalty.creditRupees)} available credit</span>
          </p>
        ) : (
          <p className="muted">Checking your points…</p>
        )}
      </div>
      <Link to="/loyalty" className="btn btn-ghost">View CW Points</Link>
    </section>
  );
}

function transactionLabel(transaction) {
  if (transaction.type === "earned") return "CW Points earned — order delivered";
  if (transaction.type === "refund") return "CW Points returned — order cancelled";
  if (transaction.type === "late_redeemed") return "CW Points used — payment confirmed late";
  return "CW Points used on an order";
}

function CWPointsIntro() {
  return (
    <>
      <header className="loyalty-intro">
        <span className="loyalty-kicker">CASEWALL REWARDS</span>
        <h1>CW Points</h1>
        <p>Every delivered order brings you closer to credit on your next CASEWALL favorite.</p>
        <span className="loyalty-intro-badge">A little thank-you for shopping with us</span>
      </header>
      <section className="loyalty-rules" aria-label="How CW Points work">
        <article className="loyalty-rule-card">
          <span className="loyalty-rule-number">01</span>
          <span className="loyalty-rule-value">+200</span>
          <h2>Earn on delivery</h2>
          <p>Get 200 CW Points when each order is marked delivered.</p>
        </article>
        <article className="loyalty-rule-card loyalty-rule-card-featured">
          <span className="loyalty-rule-number">02</span>
          <span className="loyalty-rule-value">₹100</span>
          <h2>Turn points into credit</h2>
          <p>Every 1,000 CW Points gives you ₹100 off a future order.</p>
        </article>
        <article className="loyalty-rule-card">
          <span className="loyalty-rule-number">03</span>
          <span className="loyalty-rule-value">Your choice</span>
          <h2>Use now or save</h2>
          <p>Redeem in your cart or keep your points for another time.</p>
        </article>
      </section>
      <p className="loyalty-fine-print">
        Only delivered orders earn points. Pending, cancelled, and undelivered orders don’t qualify.
        There’s no need to have ordered before to join.
      </p>
    </>
  );
}

export default function LoyaltyPage() {
  useSeo({ title: "CW Points | CASEWALL", path: "/loyalty", noindex: true });
  const { user, ready, loyalty, error } = useLoyaltySummary();
  const { loyaltyPointsToRedeem, setLoyaltyRedemption } = useCart();

  if (!ready) {
    return <main className="page"><div className="acct-wrap"><p className="muted">Loading your account…</p></div></main>;
  }
  if (!user) {
    return (
      <div className="page">
        <main className="acct-wrap loyalty-page">
          <CWPointsIntro />
          <section className="loyalty-join card-panel">
            <div>
              <span className="loyalty-kicker">READY WHEN YOU ARE</span>
              <h2>Start earning with your next order</h2>
              <p>Sign in with Google to keep your CW Points in one place, track your balance, and choose when to use them.</p>
              <p className="loyalty-guest-note">Already ordered as a guest? Sign in with the same verified email you used at checkout to link eligible delivered orders.</p>
            </div>
            <SignInButton label="Sign in to save CW Points" />
          </section>
          <Link to="/" className="loyalty-shop-link">Explore CASEWALL <span aria-hidden="true">→</span></Link>
        </main>
        <Footer />
      </div>
    );
  }

  return (
    <div className="page">
      <main className="acct-wrap loyalty-page">
        <Link to="/account" className="crumb-back">← My account</Link>
        <CWPointsIntro />
        {error ? (
          <p className="form-error">{error}</p>
        ) : !loyalty ? (
          <section className="loyalty-loading card-panel" role="status">
            <span className="loyalty-loading-mark" aria-hidden="true">CW</span>
            <span>Checking your delivered orders and CW Points balance…</span>
          </section>
        ) : (
          <>
            <section className="loyalty-hero card-panel">
              <div className="loyalty-hero-copy">
                <p className="loyalty-eyebrow">YOUR REWARDS WALLET</p>
                <p className="loyalty-points-large">{loyalty.pointsBalance.toLocaleString("en-IN")} <span>CW Points</span></p>
                <p className="loyalty-credit">{formatINR(loyalty.creditRupees)} <span>available to redeem</span></p>
                {loyalty.eligibleDeliveredOrders > 0 ? <p className="loyalty-order-count">
                {loyalty.eligibleDeliveredOrders} delivered order{loyalty.eligibleDeliveredOrders === 1 ? "" : "s"} counted ·
                {" "}{loyalty.pointsPerDeliveredOrder} CW Points per delivered order
                </p> : <p className="loyalty-order-count">No delivered orders counted yet. Your first {loyalty.pointsPerDeliveredOrder} CW Points will arrive after delivery.</p>}
              </div>
              {loyalty.pointsBalance >= POINTS_PER_REWARD ? (
                <div className="loyalty-redeem-panel">
                  <label className="loyalty-next-order" htmlFor="loyalty-next-order">
                    Choose points for your next order
                    <select
                      id="loyalty-next-order"
                      className="coupon-input"
                      value={Math.min(loyaltyPointsToRedeem, Math.floor(loyalty.pointsBalance / POINTS_PER_REWARD) * POINTS_PER_REWARD)}
                      onChange={(event) => setLoyaltyRedemption(event.target.value)}
                    >
                      <option value="0">Save my points</option>
                      {Array.from(
                        { length: Math.floor(loyalty.pointsBalance / POINTS_PER_REWARD) },
                        (_, index) => (index + 1) * POINTS_PER_REWARD
                      ).map((points) => (
                        <option key={points} value={points}>
                          {points.toLocaleString("en-IN")} CW Points · {formatINR((points / POINTS_PER_REWARD) * loyalty.rupeesPerReward)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <Link to="/cart" className="btn btn-primary">Shop and use points <span aria-hidden="true">→</span></Link>
                </div>
              ) : (
                <Link to="/" className="btn btn-primary loyalty-shop-button">Shop for your first reward <span aria-hidden="true">→</span></Link>
              )}
            </section>

            <section className="loyalty-history">
              <div className="loyalty-section-heading">
                <div>
                  <span className="loyalty-kicker">YOUR ACCOUNT</span>
                  <h2>Recent activity</h2>
                </div>
                <span className="loyalty-history-note">Points are added after delivery</span>
              </div>
              {loyalty.transactions.length === 0 ? (
                <div className="loyalty-empty card-panel">
                  <span className="loyalty-empty-icon" aria-hidden="true">✦</span>
                  <div>
                    <strong>Your rewards story starts here</strong>
                    <p>Your CW Points activity will appear after your first order is delivered.</p>
                  </div>
                  <Link to="/">Start shopping <span aria-hidden="true">→</span></Link>
                </div>
              ) : (
                <ul>
                  {loyalty.transactions.map((transaction) => (
                    <li key={transaction.id} className="card-panel">
                      <span className={`loyalty-transaction-icon ${transaction.type === "earned" || transaction.type === "refund" ? "loyalty-transaction-earned" : ""}`} aria-hidden="true">
                        {transaction.type === "earned" || transaction.type === "refund" ? "+" : "−"}
                      </span>
                      <span>
                        <strong>{transactionLabel(transaction)}</strong>
                        {transaction.orderId && <small>Order #{transaction.orderId.slice(0, 8).toUpperCase()}{transaction.createdAt ? ` · ${new Date(transaction.createdAt).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}` : ""}</small>}
                      </span>
                      <b className={transaction.type === "earned" || transaction.type === "refund" ? "loyalty-positive" : ""}>
                        {transaction.type === "earned" || transaction.type === "refund" ? "+" : "−"}
                        {Number(transaction.points).toLocaleString("en-IN")}
                      </b>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </main>
      <Footer />
    </div>
  );
}
