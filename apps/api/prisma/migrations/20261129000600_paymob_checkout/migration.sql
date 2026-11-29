ALTER TABLE `Payment`
    MODIFY `paymentMethod` ENUM('PAYPAL', 'VISA_CARD', 'APPLE_PAY', 'PAYMOB') NOT NULL,
    ADD COLUMN `paymobOrderId` VARCHAR(64) NULL,
    ADD COLUMN `paymobCheckoutUrl` TEXT NULL,
    ADD COLUMN `checkoutStartedAt` DATETIME(3) NULL,
    ADD COLUMN `refundSubmittedAt` DATETIME(3) NULL,
    ADD UNIQUE INDEX `Payment_paymobOrderId_key` (`paymobOrderId`);
