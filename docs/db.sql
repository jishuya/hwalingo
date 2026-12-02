BEGIN;

-- =========================================================
-- 1. 사용자
-- =========================================================
CREATE TABLE users (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    email           VARCHAR(255) UNIQUE,
    password_hash   TEXT,
    display_name    VARCHAR(100) NOT NULL,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);


CREATE TABLE social_identities (
    user_id  BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    provider TEXT NOT NULL CHECK (provider IN ('kakao', 'naver', 'google')),
    subject  TEXT NOT NULL CHECK (subject <> ''),
    PRIMARY KEY (provider, subject),
    UNIQUE (user_id, provider)
);

-- =========================================================
-- 2. 어휘
-- =========================================================
CREATE TABLE vocabularies (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id         BIGINT NOT NULL,
    language_code   VARCHAR(10) NOT NULL DEFAULT 'en',
    word            VARCHAR(255) NOT NULL,
    meaning         TEXT NOT NULL,
    context_meaning TEXT,
    cefr_level      VARCHAR(2),
    part_of_speech  TEXT,
    pronunciation   TEXT,
    etymology       TEXT,
    memory_tip      TEXT,
    example_sentence TEXT,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    archived_at     TIMESTAMPTZ,

    CONSTRAINT vocabularies_user_fk
        FOREIGN KEY (user_id)
        REFERENCES users (id)
        ON DELETE CASCADE,

    CONSTRAINT vocabularies_cefr_level_check
        CHECK (
            cefr_level IS NULL
            OR cefr_level IN ('A1', 'A2', 'B1', 'B2', 'C1', 'C2')
        ),

    CONSTRAINT vocabularies_user_language_word_unique
        UNIQUE (user_id, language_code, word)
);

-- 단어 검색용
CREATE INDEX idx_vocabularies_word
    ON vocabularies (word);


-- =========================================================
-- 3. 즐겨찾기 단어장
-- =========================================================
CREATE TABLE favorite_vocabularies (
    id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    vocabulary_id   BIGINT NOT NULL,
    saved_at        TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT favorite_vocabularies_vocabulary_fk
        FOREIGN KEY (vocabulary_id)
        REFERENCES vocabularies (id)
        ON DELETE CASCADE,

    CONSTRAINT favorite_vocabularies_vocabulary_unique
        UNIQUE (vocabulary_id)
);

-- vocabulary_id가 사용자 소유 vocabularies를 가리키므로 별도 user_id는 저장하지 않는다.
CREATE INDEX idx_favorite_vocabularies_vocabulary_id
    ON favorite_vocabularies (vocabulary_id);


-- =========================================================
-- 4. 사용자별 단어 학습 진행도
-- =========================================================
CREATE TABLE vocabulary_progress (
    id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id             BIGINT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    vocabulary_id       BIGINT NOT NULL REFERENCES vocabularies (id) ON DELETE CASCADE,
    mastery_level       SMALLINT NOT NULL DEFAULT 0 CHECK (mastery_level BETWEEN 0 AND 7),
    mastery_score       NUMERIC(5, 2) NOT NULL DEFAULT 0 CHECK (mastery_score BETWEEN 0 AND 100),
    total_attempts      INTEGER NOT NULL DEFAULT 0,
    correct_count       INTEGER NOT NULL DEFAULT 0,
    incorrect_count     INTEGER NOT NULL DEFAULT 0,
    correct_streak      INTEGER NOT NULL DEFAULT 0,
    incorrect_streak    INTEGER NOT NULL DEFAULT 0,
    last_reviewed_at    TIMESTAMPTZ,
    next_review_at      TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    mastered_at         TIMESTAMPTZ,
    algorithm_version   VARCHAR(30) NOT NULL DEFAULT 'fixed-v1',
    algorithm_state     JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (user_id, vocabulary_id),
    CHECK (
        total_attempts >= 0 AND correct_count >= 0 AND incorrect_count >= 0
        AND correct_streak >= 0 AND incorrect_streak >= 0
        AND total_attempts = correct_count + incorrect_count
    )
);

CREATE INDEX idx_vocabulary_progress_due
    ON vocabulary_progress (user_id, next_review_at);

CREATE INDEX idx_vocabulary_progress_mastery
    ON vocabulary_progress (user_id, mastery_level);


-- =========================================================
-- 5. 퀴즈 기록
-- =========================================================
CREATE TABLE quizzes (
    id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id             BIGINT NOT NULL,
    vocabulary_id       BIGINT NOT NULL,
    submitted_answer    TEXT,
    result              VARCHAR(10) NOT NULL,
    used_hint           BOOLEAN NOT NULL DEFAULT FALSE,
    response_time_ms    INTEGER,
    answered_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT quizzes_user_fk
        FOREIGN KEY (user_id)
        REFERENCES users (id)
        ON DELETE CASCADE,

    CONSTRAINT quizzes_vocabulary_fk
        FOREIGN KEY (vocabulary_id)
        REFERENCES vocabularies (id)
        ON DELETE CASCADE,

    CONSTRAINT quizzes_result_check
        CHECK (result IN ('correct', 'incorrect', 'pass', 'revealed')),

    CONSTRAINT quizzes_response_time_check
        CHECK (response_time_ms IS NULL OR response_time_ms >= 0)
);

-- 사용자별 최근 퀴즈 기록 조회
CREATE INDEX idx_quizzes_user_answered_at
    ON quizzes (user_id, answered_at DESC);

-- 단어별 정답률 및 오답 통계 계산
CREATE INDEX idx_quizzes_vocabulary_result
    ON quizzes (vocabulary_id, result);


-- =========================================================
-- 6. 학습 활동
-- =========================================================
CREATE TABLE learning_activities (
    id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id             BIGINT NOT NULL,
    activity_type       VARCHAR(30) NOT NULL,
    duration_seconds    INTEGER NOT NULL DEFAULT 0,
    activity_at         TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT learning_activities_user_fk
        FOREIGN KEY (user_id)
        REFERENCES users (id)
        ON DELETE CASCADE,

    CONSTRAINT learning_activities_type_check
        CHECK (
            activity_type IN (
                'analysis',
                'vocabulary',
                'quiz',
                'story'
            )
        ),

    CONSTRAINT learning_activities_duration_check
        CHECK (duration_seconds >= 0)
);

-- 사용자별 활동 내역, 학습 시간, 스트릭 계산
CREATE INDEX idx_learning_activities_user_activity_at
    ON learning_activities (user_id, activity_at DESC);


-- =========================================================
-- 7. AI 스토리
-- =========================================================
CREATE TABLE ai_stories (
    id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    user_id             BIGINT NOT NULL,
    title               TEXT NOT NULL,
    english_content     TEXT NOT NULL,
    korean_translation  TEXT,
    used_words          TEXT[] NOT NULL DEFAULT '{}',
    created_at          TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT ai_stories_user_fk
        FOREIGN KEY (user_id)
        REFERENCES users (id)
        ON DELETE CASCADE
);

-- 사용자별 생성 스토리 목록 조회
CREATE INDEX idx_ai_stories_user_created_at
    ON ai_stories (user_id, created_at DESC);


-- =========================================================
-- 8. 사용자 설정
-- =========================================================
CREATE TABLE user_settings (
    user_id                 BIGINT PRIMARY KEY,
    theme                   VARCHAR(10) NOT NULL DEFAULT 'light',
    interface_language      VARCHAR(10) NOT NULL DEFAULT 'ko',
    target_language         VARCHAR(10) NOT NULL DEFAULT 'en',
    notifications_enabled   BOOLEAN NOT NULL DEFAULT TRUE,
    updated_at              TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT user_settings_user_fk
        FOREIGN KEY (user_id)
        REFERENCES users (id)
        ON DELETE CASCADE,

    CONSTRAINT user_settings_theme_check
        CHECK (theme IN ('light', 'dark', 'system'))
);

-- 비동기 AI 문장 분석 작업

CREATE TABLE IF NOT EXISTS sentence_analysis_jobs (
    id UUID PRIMARY KEY,
    user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    request_data JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'completed', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    result JSONB,
    error_message TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    finished_at TIMESTAMPTZ
);

-- One outstanding analysis per user also makes retried POST requests idempotent.
CREATE UNIQUE INDEX IF NOT EXISTS idx_analysis_jobs_active_user
    ON sentence_analysis_jobs(user_id) WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS idx_analysis_jobs_queue
    ON sentence_analysis_jobs(created_at) WHERE status = 'queued';
CREATE INDEX IF NOT EXISTS idx_analysis_jobs_user_created
    ON sentence_analysis_jobs(user_id, created_at DESC);


COMMIT;
