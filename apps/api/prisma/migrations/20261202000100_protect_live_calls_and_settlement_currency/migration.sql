-- Retain previous rooms for audit and keep at most one current room.
UPDATE CallSession
SET status = IF(status = 'RINGING', 'MISSED', 'ENDED'),
    endedAt = COALESCE(endedAt, expiresAt)
WHERE status IN ('RINGING', 'ACTIVE') AND expiresAt <= UTC_TIMESTAMP(3);

UPDATE CallSession AS session
JOIN (
  SELECT id, ROW_NUMBER() OVER (
    PARTITION BY appointmentId
    ORDER BY (status = 'ACTIVE') DESC, createdAt DESC, id DESC
  ) AS roomRank
  FROM CallSession
  WHERE status IN ('RINGING', 'ACTIVE')
) AS ranked ON ranked.id = session.id
SET session.status = 'ENDED', session.endedAt = UTC_TIMESTAMP(3)
WHERE ranked.roomRank > 1;

CREATE UNIQUE INDEX CallSession_one_live_per_appointment ON CallSession
  ((CASE WHEN status IN ('RINGING', 'ACTIVE') THEN appointmentId ELSE NULL END));

-- Existing payout records must retain their amounts and references.
ALTER TABLE DoctorSettlement
  ADD COLUMN legacyMixedCurrency BOOLEAN NOT NULL DEFAULT FALSE,
  ADD UNIQUE INDEX DoctorSettlement_doctor_period_currency_key
    (doctorProfileId, periodYear, periodMonth, currency),
  DROP INDEX DoctorSettlement_doctorProfileId_periodYear_periodMonth_key;

UPDATE DoctorSettlement AS parent
SET legacyMixedCurrency = TRUE
WHERE status <> 'DRAFT' AND EXISTS (
  SELECT 1 FROM SettlementLedgerEntry AS item
  WHERE item.settlementId = parent.id AND item.currency <> parent.currency
);

-- Split unreleased balances while preserving ledger entry IDs and timestamps.
CREATE TEMPORARY TABLE cure_affected_settlements AS
SELECT parent.id
FROM DoctorSettlement AS parent
WHERE parent.status = 'DRAFT' AND EXISTS (
  SELECT 1 FROM SettlementLedgerEntry AS item
  WHERE item.settlementId = parent.id AND item.currency <> parent.currency
);

UPDATE DoctorSettlement AS parent
JOIN cure_affected_settlements AS affected ON affected.id = parent.id
JOIN (
  SELECT settlementId, MIN(currency) AS currency
  FROM SettlementLedgerEntry
  GROUP BY settlementId
) AS first_currency ON first_currency.settlementId = parent.id
SET parent.currency = first_currency.currency
WHERE NOT EXISTS (
  SELECT 1 FROM SettlementLedgerEntry AS item
  WHERE item.settlementId = parent.id AND item.currency = parent.currency
);

CREATE TEMPORARY TABLE cure_split_settlements AS
SELECT UUID() AS id, parent.id AS originalId, parent.doctorProfileId,
       parent.periodYear, parent.periodMonth, item.currency, parent.createdAt
FROM DoctorSettlement AS parent
JOIN cure_affected_settlements AS affected ON affected.id = parent.id
JOIN SettlementLedgerEntry AS item ON item.settlementId = parent.id
WHERE item.currency <> parent.currency
GROUP BY parent.id, parent.doctorProfileId, parent.periodYear,
         parent.periodMonth, item.currency, parent.createdAt;

INSERT INTO DoctorSettlement (id, doctorProfileId, periodYear, periodMonth, currency, createdAt, updatedAt)
SELECT id, doctorProfileId, periodYear, periodMonth, currency, createdAt, UTC_TIMESTAMP(3)
FROM cure_split_settlements;

UPDATE SettlementLedgerEntry AS item
JOIN cure_split_settlements AS split
  ON split.originalId = item.settlementId AND split.currency = item.currency
SET item.settlementId = split.id;

INSERT INTO cure_affected_settlements (id)
SELECT id FROM cure_split_settlements;

UPDATE SettlementLedgerEntry AS item
JOIN (
  SELECT item.id, item.retainedDeltaMinor, SUM(item.retainedDeltaMinor) OVER (
    PARTITION BY item.settlementId
    ORDER BY item.createdAt, item.id
    ROWS UNBOUNDED PRECEDING
  ) AS runningRetained
  FROM SettlementLedgerEntry AS item
  JOIN cure_affected_settlements AS affected ON affected.id = item.settlementId
) AS running ON running.id = item.id
SET item.feeDeltaMinor =
      FLOOR(running.runningRetained * 0.03 + 0.5) -
      FLOOR((running.runningRetained - running.retainedDeltaMinor) * 0.03 + 0.5),
    item.netDeltaMinor = running.retainedDeltaMinor - (
      FLOOR(running.runningRetained * 0.03 + 0.5) -
      FLOOR((running.runningRetained - running.retainedDeltaMinor) * 0.03 + 0.5)
    );

UPDATE DoctorSettlement AS parent
JOIN (
  SELECT item.settlementId, SUM(item.grossDeltaMinor) AS gross,
         SUM(item.refundDeltaMinor) AS refunded, SUM(item.retainedDeltaMinor) AS retained,
         SUM(item.feeDeltaMinor) AS fee, SUM(item.netDeltaMinor) AS net
  FROM SettlementLedgerEntry AS item
  JOIN cure_affected_settlements AS affected ON affected.id = item.settlementId
  GROUP BY item.settlementId
) AS totals ON totals.settlementId = parent.id
SET parent.grossMinor = totals.gross, parent.refundedMinor = totals.refunded,
    parent.retainedMinor = totals.retained, parent.platformFeeMinor = totals.fee,
    parent.netPayoutMinor = totals.net, parent.updatedAt = UTC_TIMESTAMP(3);

DROP TEMPORARY TABLE cure_split_settlements;
DROP TEMPORARY TABLE cure_affected_settlements;
