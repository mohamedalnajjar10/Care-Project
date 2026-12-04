-- Deploy with auth traffic paused until all API instances use SHA-256 lookups.
UPDATE `RefreshToken`
SET `token` = SHA2(`token`, 256)
WHERE NOT REGEXP_LIKE(`token`, '^[a-f0-9]{64}$', 'c');
