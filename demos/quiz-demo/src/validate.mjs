const invalid = (path = '', rule = 'INVALID_SHAPE') => {
  throw Object.assign(Error('QUIZ_INVALID'), { issue: { rule, path } });
};
const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const keys = (value, names) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join('|') === [...names].sort().join('|');

export function validateQuiz(quiz) {
  if (!keys(quiz, ['title', 'intro', 'dimensions', 'questions', 'results'])
    || !text(quiz.title, 40) || !text(quiz.intro, 140)
    || !Array.isArray(quiz.dimensions) || quiz.dimensions.length !== 4
    || quiz.dimensions.some(item => !text(item, 16))
    || new Set(quiz.dimensions).size !== 4
    || !Array.isArray(quiz.questions) || quiz.questions.length !== 7
    || !Array.isArray(quiz.results) || quiz.results.length !== 4) invalid();
  const dimensions = new Set(quiz.dimensions);
  for (const [q, question] of quiz.questions.entries()) {
    const base = '/questions/' + q;
    if (!keys(question, ['prompt', 'options']) || !text(question.prompt, 100)
      || !Array.isArray(question.options) || question.options.length !== 4) invalid(base);
    const seen = new Set();
    for (const [o, option] of question.options.entries()) {
      const path = base + '/options/' + o;
      if (!keys(option, ['text', 'dimension']) || !text(option.text, 80)) invalid(path);
      if (!dimensions.has(option.dimension)) invalid(path + '/dimension', 'UNKNOWN_DIMENSION');
      if (seen.has(option.dimension)) invalid(path + '/dimension', 'DUPLICATE_DIMENSION');
      seen.add(option.dimension);
    }
  }
  const results = new Set();
  for (const [i, result] of quiz.results.entries()) {
    if (!keys(result, ['dimension', 'title', 'description'])
      || !dimensions.has(result.dimension) || results.has(result.dimension)
      || !text(result.title, 40) || !text(result.description, 250)) invalid('/results/' + i, 'INVALID_RESULT');
    results.add(result.dimension);
  }
  return structuredClone(quiz);
}

// Only host-generated paths and rule identifiers may enter the diagnostic record.
export function inspectQuiz(quiz) {
  try { validateQuiz(quiz); return { pass: true, issues: [] }; }
  catch (error) {
    if (!error.issue) throw error;
    return { pass: false, issues: [error.issue] };
  }
}
