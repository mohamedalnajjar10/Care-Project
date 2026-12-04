-- Set default clinic timezone to Africa/Cairo and update existing UTC defaults
ALTER TABLE `DoctorProfile` MODIFY `clinicTimezone` VARCHAR(64) NOT NULL DEFAULT 'Africa/Cairo';
UPDATE `DoctorProfile` SET `clinicTimezone` = 'Africa/Cairo' WHERE `clinicTimezone` = 'UTC';
