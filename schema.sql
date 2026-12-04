sudo mysql iq_stars_db -e "
ALTER TABLE users ADD COLUMN IF NOT EXISTS ban_until DATETIME NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS card_number VARCHAR(20) NULL;
ALTER TABLE questions ADD COLUMN IF NOT EXISTS difficulty ENUM('easy', 'medium', 'hard') DEFAULT 'easy';
ALTER TABLE questions ADD COLUMN IF NOT EXISTS stage INT DEFAULT 1;

CREATE TABLE IF NOT EXISTS transfers (
    id INT AUTO_INCREMENT PRIMARY KEY,
    sender_id BIGINT NOT NULL,
    receiver_id BIGINT NOT NULL,
    receiver_name VARCHAR(255),
    amount INT NOT NULL,
    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS mandatory_channels (
    id INT AUTO_INCREMENT PRIMARY KEY,
    channel_username VARCHAR(100) NOT NULL UNIQUE,
    channel_title VARCHAR(150) NOT NULL
);

INSERT IGNORE INTO settings (setting_key, setting_value) VALUES ('proof_channel', ''), ('sub_required', '0');
"