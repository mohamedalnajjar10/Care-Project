ALTER TABLE `DoctorProfile`
    ADD COLUMN `clinicTimezone` VARCHAR(64) NOT NULL DEFAULT 'UTC',
    ADD COLUMN `bookingLeadTimeMinutes` INTEGER NOT NULL DEFAULT 60;

CREATE TABLE `AppointmentSlot` (
    `id` VARCHAR(191) NOT NULL,
    `doctorProfileId` VARCHAR(191) NOT NULL,
    `startsAt` DATETIME(3) NOT NULL,
    `endsAt` DATETIME(3) NOT NULL,
    `isPublished` BOOLEAN NOT NULL DEFAULT true,
    UNIQUE INDEX `AppointmentSlot_doctorProfileId_startsAt_key`(`doctorProfileId`, `startsAt`),
    PRIMARY KEY (`id`),
    CONSTRAINT `AppointmentSlot_doctorProfileId_fkey` FOREIGN KEY (`doctorProfileId`) REFERENCES `DoctorProfile`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `Appointment`
    MODIFY COLUMN `status` ENUM('PENDING', 'CONFIRMED', 'CANCELLED', 'COMPLETED', 'RESCHEDULED', 'EXPIRED') NOT NULL DEFAULT 'PENDING',
    ADD COLUMN `slotId` VARCHAR(191) NULL,
    ADD COLUMN `expiresAt` DATETIME(3) NULL,
    ADD COLUMN `idempotencyKey` VARCHAR(64) NULL,
    ADD COLUMN `requestHash` CHAR(64) NULL,
    ADD COLUMN `quotedAmount` DECIMAL(10, 2) NULL,
    ADD COLUMN `quotedCurrency` CHAR(3) NULL,
    ADD UNIQUE INDEX `Appointment_patientId_idempotencyKey_key`(`patientId`, `idempotencyKey`),
    ADD INDEX `Appointment_status_expiresAt_id_idx`(`status`, `expiresAt`, `id`),
    ADD INDEX `Appointment_slotId_idx`(`slotId`),
    ADD CONSTRAINT `Appointment_slotId_fkey` FOREIGN KEY (`slotId`) REFERENCES `AppointmentSlot`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE `SlotReservation` (
    `slotId` VARCHAR(191) NOT NULL,
    `appointmentId` VARCHAR(191) NOT NULL,
    UNIQUE INDEX `SlotReservation_appointmentId_key`(`appointmentId`),
    PRIMARY KEY (`slotId`),
    CONSTRAINT `SlotReservation_slotId_fkey` FOREIGN KEY (`slotId`) REFERENCES `AppointmentSlot`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT `SlotReservation_appointmentId_fkey` FOREIGN KEY (`appointmentId`) REFERENCES `Appointment`(`id`) ON DELETE CASCADE ON UPDATE CASCADE
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
