CREATE TABLE `BackgroundJobLease` (
  `name` VARCHAR(64) NOT NULL,
  `owner` VARCHAR(36) NOT NULL,
  `expiresAt` DATETIME(3) NOT NULL,
  PRIMARY KEY (`name`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

ALTER TABLE `MessageAttachment`
  ADD COLUMN `clientUploadId` VARCHAR(36) NULL,
  ADD UNIQUE INDEX `MessageAttachment_upload_key` (`conversationId`, `uploaderId`, `clientUploadId`),
  ADD INDEX `MessageAttachment_cleanup_idx` (`messageId`, `createdAt`);

CREATE INDEX `Conversation_patient_activity_idx` ON `Conversation` (`patientId`, `updatedAt`, `id`);
CREATE INDEX `Conversation_doctor_activity_idx` ON `Conversation` (`doctorProfileId`, `updatedAt`, `id`);
