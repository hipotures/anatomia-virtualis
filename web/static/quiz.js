// Pure ES module state machine for 3D Pin Quizzes ("egzamin szpilkowy").
// Supports both `identify_pin` (4-option multiple choice) and `find_structure`
// (3D laser/mouse pick with progressive hints and bilateral TA2 twin tolerance).

export class PinQuizController {
  constructor() {
    this.session = null;
    this.index = 0;
    this.score = 0;
    this.hintLevel = 0; // 0 = none, 1 = system, 2 = region, 3 = ghost reveal
    this.lastOutcome = null; // { correct, pickedId, expectedId, expectedName }
    this.finished = false;
    this._lastSubmitMs = 0;
    this._lastPickedId = null;
  }

  start(session) {
    this.session = session;
    this.index = 0;
    this.score = 0;
    this.hintLevel = 0;
    this.lastOutcome = null;
    this.finished = !session?.questions || session.questions.length === 0;
    this._lastSubmitMs = 0;
    this._lastPickedId = null;
    return this.currentQuestion();
  }

  stop() {
    this.session = null;
    this.index = 0;
    this.score = 0;
    this.hintLevel = 0;
    this.lastOutcome = null;
    this.finished = false;
    this._lastSubmitMs = 0;
    this._lastPickedId = null;
  }

  isActive() {
    return this.session !== null && !this.finished;
  }

  currentQuestion() {
    if (!this.session || this.finished) return null;
    return this.session.questions[this.index] || null;
  }

  /**
   * Advance progressive hints in `find_structure` mode:
   * 1 -> system name, 2 -> anatomical region, 3 -> ghost surrounding layers.
   */
  nextHint() {
    const q = this.currentQuestion();
    if (!q) return { level: 0, text: "", ghostOthers: false };
    this.hintLevel = Math.min(3, this.hintLevel + 1);
    const text = q.hints?.[this.hintLevel - 1] || "";
    return {
      level: this.hintLevel,
      text,
      ghostOthers: this.hintLevel >= 3,
    };
  }

  /**
   * Evaluate a choice/3D pick against the current question.
   * Accepts exact `target_id` or a bilateral twin sharing the same TA2 code.
   * Guards against accidental double-clicks via optional `expectedIndex` and a
   * 180 ms duplicate-pick debounce.
   */
  submitAnswer(pickedId, structuresById = null, { expectedIndex = null, nowMs = Date.now() } = {}) {
    const q = this.currentQuestion();
    if (!q) return null;
    if (expectedIndex !== null && expectedIndex !== this.index) {
      return null;
    }
    if (this._lastPickedId === pickedId && nowMs - this._lastSubmitMs < 180) {
      return null;
    }
    this._lastPickedId = pickedId;
    this._lastSubmitMs = nowMs;

    let correct = pickedId === q.target_id;
    if (!correct && q.ta2_code && structuresById) {
      const picked = structuresById.get(pickedId);
      if (picked && picked.ta2_code === q.ta2_code) {
        correct = true;
      }
    }

    if (correct) this.score += 1;
    this.lastOutcome = {
      correct,
      pickedId,
      expectedId: q.target_id,
      expectedNameEn: q.name_en,
      expectedNameLa: q.name_la,
      expectedNamePl: q.name_pl,
    };

    if (this.index + 1 >= this.session.questions.length) {
      this.finished = true;
    } else {
      this.index += 1;
      this.hintLevel = 0;
    }
    return {
      outcome: this.lastOutcome,
      finished: this.finished,
      nextQuestion: this.currentQuestion(),
      score: this.score,
      total: this.session.questions.length,
    };
  }

  summary() {
    const total = this.session?.questions?.length || 0;
    return {
      exam: Boolean(this.exam),
      active: this.isActive(),
      finished: this.finished,
      mode: this.session?.mode || null,
      index: this.index,
      total,
      score: this.score,
      hintLevel: this.hintLevel,
      lastOutcome: this.lastOutcome,
      question: this.currentQuestion(),
    };
  }
}
