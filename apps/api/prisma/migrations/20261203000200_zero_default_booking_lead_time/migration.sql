-- Allow patients to book any published future slot immediately by default
ALTER TABLE `DoctorProfile` MODIFY `bookingLeadTimeMinutes` INTEGER NOT NULL DEFAULT 0;

UPDATE `DoctorProfile`
SET `bookingLeadTimeMinutes` = 0
WHERE `bookingLeadTimeMinutes` = 60;
