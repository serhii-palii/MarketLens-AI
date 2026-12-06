-- FILE: api/migrations/0004_review_rules.sql
-- Review rules enforced by the database: only succeeded analyses can be reviewed, and a rejection needs a reason.
-- A human decision belongs to one analysis row. A re-analysis inserts a new analysis row, so it can never change or
-- replace an earlier decision, and analyses and review actions stay immutable (0001).

CREATE TRIGGER review_actions_require_succeeded_analysis BEFORE INSERT ON review_actions
WHEN COALESCE((SELECT status FROM ai_analyses WHERE id = NEW.analysis_id), '') <> 'succeeded'
BEGIN
  SELECT RAISE(ABORT, 'only succeeded analyses can be reviewed');
END;

-- Keep the minimum length in step with MIN_REJECTION_NOTE_LENGTH in schemas.ts.
CREATE TRIGGER review_actions_rejection_needs_reason BEFORE INSERT ON review_actions
WHEN NEW.state = 'rejected' AND length(trim(NEW.note)) < 5
BEGIN
  SELECT RAISE(ABORT, 'a rejection needs a reason of at least 5 characters');
END;