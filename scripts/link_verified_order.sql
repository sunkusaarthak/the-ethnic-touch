-- Operator-only. Verify the historical purchase against independent evidence
-- (e.g. matched payment receipt) and verify the customer's Firebase UID.
-- Run in psql with -v order_id=... -v verified_uid=... -f scripts/link_verified_order.sql.
-- A zero-row result means no unlinked order matched an existing profile.
\set ON_ERROR_STOP on
WITH linked AS (
    UPDATE orders SET checkout_user_id = :'verified_uid'
    WHERE id = :'order_id' AND checkout_user_id = ''
      AND EXISTS (SELECT 1 FROM profiles WHERE user_id = :'verified_uid' AND user_id <> '')
    RETURNING id, spin_tickets_awarded
), requeued AS (
    UPDATE order_confirmation_jobs j
    SET completed_at = NULL, available_at = now()
    FROM linked WHERE j.order_id = linked.id AND j.kind = 'spin' AND linked.spin_tickets_awarded = 0
    RETURNING j.order_id
)
SELECT id AS linked_order, EXISTS (SELECT 1 FROM requeued) AS spin_requeued FROM linked;
