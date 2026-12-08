import { z } from "zod";

export const QUESTION_SKIPPED = "[Question skipped; no answer or authorization was provided.]";
export const QUESTION_ANSWER_MAX_LENGTH = 1600;
export const QUESTIONNAIRE_ANSWER_PREFIX = "mycellios:questionnaire:v1:";

export const QuestionnaireAnswers = z.array(z.object({
  questionId: z.string().min(1).max(80),
  values: z.array(z.string().trim().min(1).max(QUESTION_ANSWER_MAX_LENGTH)).max(5),
})).min(1).max(3);
export type QuestionnaireAnswers = z.infer<typeof QuestionnaireAnswers>;

export function encodeQuestionnaireAnswers(answers: QuestionnaireAnswers): string {
  return QUESTIONNAIRE_ANSWER_PREFIX + JSON.stringify(answers);
}

export function readQuestionnaireAnswers(answer: string, questions: AgentQuestion[]): QuestionnaireAnswers | null {
  if (!answer.startsWith(QUESTIONNAIRE_ANSWER_PREFIX)) return null;
  try {
    const answers = QuestionnaireAnswers.parse(JSON.parse(answer.slice(QUESTIONNAIRE_ANSWER_PREFIX.length)));
    if (answers.length !== questions.length || answers.some((entry, index) => {
      const question = questions[index]!;
      return entry.questionId !== question.id ||
        entry.values.length > (question.multiSelect ? question.options.length + 1 : 1);
    })) return null;
    return answers;
  } catch {
    return null;
  }
}

/** Plain questions only. Permissions and credentials keep their dedicated flows. */
export const AgentQuestion = z.object({
  id: z.string().min(1).max(80),
  question: z.string().min(1).max(240),
  options: z.array(z.object({
    id: z.string().min(1).max(80),
    label: z.string().min(1).max(80),
    description: z.string().max(160).optional(),
  })).max(4),
  multiSelect: z.boolean().optional(),
});
export type AgentQuestion = z.infer<typeof AgentQuestion>;
export const AgentQuestions = z.array(AgentQuestion).min(1).max(3).superRefine((questions, ctx) => {
  if (new Set(questions.map(q => q.id)).size !== questions.length)
    ctx.addIssue({ code: "custom", message: "Question IDs must be unique" });
  for (const question of questions) {
    if (new Set(question.options.map(option => option.id)).size !== question.options.length ||
      new Set(question.options.map(option => option.label)).size !== question.options.length)
      ctx.addIssue({ code: "custom", message: "Options must be unique" });
  }
});
