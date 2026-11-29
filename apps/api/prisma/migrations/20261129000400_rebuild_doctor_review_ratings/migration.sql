UPDATE `DoctorProfile` AS doctor
LEFT JOIN (
  SELECT `doctorProfileId`,
         ROUND(CAST(AVG(`rating`) AS DECIMAL(10, 5)), 1) AS averageRating,
         COUNT(*) AS reviewCount
  FROM `Review`
  GROUP BY `doctorProfileId`
) AS scores ON scores.`doctorProfileId` = doctor.`id`
SET doctor.`rating` = COALESCE(scores.averageRating, 0),
    doctor.`reviewsCount` = COALESCE(scores.reviewCount, 0);
