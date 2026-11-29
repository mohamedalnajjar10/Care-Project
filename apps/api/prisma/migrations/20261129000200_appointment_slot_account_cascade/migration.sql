ALTER TABLE `Appointment`
    DROP FOREIGN KEY `Appointment_slotId_fkey`,
    ADD CONSTRAINT `Appointment_slot_reference_fkey` FOREIGN KEY (`slotId`) REFERENCES `AppointmentSlot`(`id`) ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE `SlotReservation`
    DROP FOREIGN KEY `SlotReservation_slotId_fkey`,
    ADD CONSTRAINT `SlotReservation_slot_owner_fkey` FOREIGN KEY (`slotId`) REFERENCES `AppointmentSlot`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE `AppointmentSlot`
    DROP FOREIGN KEY `AppointmentSlot_doctorProfileId_fkey`,
    ADD CONSTRAINT `AppointmentSlot_doctor_owner_fkey` FOREIGN KEY (`doctorProfileId`) REFERENCES `DoctorProfile`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
