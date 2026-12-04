-- CreateTable
CREATE TABLE `DoctorSettlement` (
    `id` VARCHAR(191) NOT NULL,
    `doctorProfileId` VARCHAR(191) NOT NULL,
    `periodYear` INTEGER NOT NULL,
    `periodMonth` INTEGER NOT NULL,
    `currency` VARCHAR(3) NOT NULL DEFAULT 'EGP',
    `grossMinor` INTEGER NOT NULL DEFAULT 0,
    `refundedMinor` INTEGER NOT NULL DEFAULT 0,
    `retainedMinor` INTEGER NOT NULL DEFAULT 0,
    `platformFeeMinor` INTEGER NOT NULL DEFAULT 0,
    `netPayoutMinor` INTEGER NOT NULL DEFAULT 0,
    `status` ENUM('DRAFT', 'APPROVED', 'PAID', 'FAILED') NOT NULL DEFAULT 'DRAFT',
    `payoutReference` VARCHAR(128) NULL,
    `failureReason` TEXT NULL,
    `approvedAt` DATETIME(3) NULL,
    `paidAt` DATETIME(3) NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `DoctorSettlement_status_periodYear_periodMonth_idx`(`status`, `periodYear`, `periodMonth`),
    UNIQUE INDEX `DoctorSettlement_doctorProfileId_periodYear_periodMonth_key`(`doctorProfileId`, `periodYear`, `periodMonth`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `SettlementLedgerEntry` (
    `id` VARCHAR(191) NOT NULL,
    `settlementId` VARCHAR(191) NOT NULL,
    `doctorProfileId` VARCHAR(191) NOT NULL,
    `paymentId` VARCHAR(191) NOT NULL,
    `appointmentId` VARCHAR(191) NOT NULL,
    `entryType` ENUM('CAPTURE', 'REFUND', 'ADJUSTMENT') NOT NULL,
    `currency` VARCHAR(3) NOT NULL DEFAULT 'EGP',
    `grossDeltaMinor` INTEGER NOT NULL,
    `refundDeltaMinor` INTEGER NOT NULL,
    `retainedDeltaMinor` INTEGER NOT NULL,
    `feeDeltaMinor` INTEGER NOT NULL,
    `netDeltaMinor` INTEGER NOT NULL,
    `occurredAt` DATETIME(3) NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `SettlementLedgerEntry_settlementId_occurredAt_idx`(`settlementId`, `occurredAt`),
    INDEX `SettlementLedgerEntry_doctorProfileId_occurredAt_idx`(`doctorProfileId`, `occurredAt`),
    UNIQUE INDEX `SettlementLedgerEntry_paymentId_entryType_key`(`paymentId`, `entryType`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `DoctorSettlement` ADD CONSTRAINT `DoctorSettlement_doctorProfileId_fkey` FOREIGN KEY (`doctorProfileId`) REFERENCES `DoctorProfile`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SettlementLedgerEntry` ADD CONSTRAINT `SettlementLedgerEntry_settlementId_fkey` FOREIGN KEY (`settlementId`) REFERENCES `DoctorSettlement`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SettlementLedgerEntry` ADD CONSTRAINT `SettlementLedgerEntry_doctorProfileId_fkey` FOREIGN KEY (`doctorProfileId`) REFERENCES `DoctorProfile`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `SettlementLedgerEntry` ADD CONSTRAINT `SettlementLedgerEntry_paymentId_fkey` FOREIGN KEY (`paymentId`) REFERENCES `Payment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
