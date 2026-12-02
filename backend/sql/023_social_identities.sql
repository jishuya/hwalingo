BEGIN;

ALTER TABLE users
    ALTER COLUMN email DROP NOT NULL,
    ALTER COLUMN password_hash DROP NOT NULL;

CREATE TABLE IF NOT EXISTS social_identities (
    user_id  BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider TEXT NOT NULL CHECK (provider IN ('kakao', 'naver', 'google')),
    subject  TEXT NOT NULL CHECK (subject <> ''),
    PRIMARY KEY (provider, subject),
    UNIQUE (user_id, provider)
);

-- Preserve user IDs and their learning records when upgrading the earlier Kakao schema.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM pg_attribute
        WHERE attrelid = 'users'::regclass AND attname = 'kakao_subject' AND NOT attisdropped
    ) THEN
        INSERT INTO social_identities (user_id, provider, subject)
        SELECT id, 'kakao', kakao_subject FROM users WHERE kakao_subject IS NOT NULL;

        ALTER TABLE users DROP COLUMN kakao_subject;
    END IF;
END $$;

COMMIT;
