# v112 — isolated candidate

The standalone Pedidos engine retains existing manual invoices and canonical payments; native R-System uses the SII fiscal document authority and its own Finance owner. Counterpart branch: BAPC-login/r-system integration/sii-procurement-v112. No automatic cross-database synchronization, no commercial SII credentials, no remote migration or deploy.

History: seven UTC calendar days from later of issue/creation and planned delivery, excluding drafts. A valid invoice associated before the cutoff keeps the order active unless explicitly closed/cancelled. Late invoices remain in history. Derived archive is not a financial status, stock move, or persistent closure. Corrections to delivery dates or voided links can alter classification.

Receipt: recommendation from linked invoice quantities and unit conversion; unmatched defaults to zero, absent invoice defaults to pending order quantity; explicit actual confirmation including zero. Existing invoice linking validates tenant/supplier/exclusive location and refuses multi-order association. Existing payment workflow stays accessible from order detail/history and mobile finance shortcuts. Native AP handoff and atomic receipt synchronization remain release blockers.

Release: require green CI for final SHA, staging-only synthetic test of seven-day cutoff, late linking, concurrent receipt replay, closure without payment, payment attachment from history, iPhone and desktop layout. No production promotion or deployment before explicit GO. Keep previous release for rollback; never delete order history. Earlier enterprise backlog is not represented as complete.
