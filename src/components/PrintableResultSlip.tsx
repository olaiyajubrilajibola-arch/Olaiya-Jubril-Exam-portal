import React, { useState } from 'react';
import { ArrowLeft, BookOpen, CheckCircle2, Printer, XCircle } from 'lucide-react';
import {
  BroadsheetEntry,
  computeGrade,
  Exam,
  ExamAttempt,
  ExamQuestion,
  getAssessmentTypeLabel,
  getExamMaxMarks,
  getGradeRemark,
  isQuestionAnswerCorrect,
  roundScore,
} from '../types';
import { formatDuration, formatTimestamp } from '../utils/schoolData';

interface PrintableResultSlipProps {
  attempt: ExamAttempt;
  broadsheet?: BroadsheetEntry | null;
  questions?: ExamQuestion[];
  exam?: Exam | null;
  onBack: () => void;
}

export const PrintableResultSlip: React.FC<PrintableResultSlipProps> = ({
  attempt,
  broadsheet,
  questions,
  exam,
  onBack,
}) => {
  const [showReview, setShowReview] = useState(false);
  const [showPassageInReview, setShowPassageInReview] = useState(false);

  const isTermly = !attempt.assessmentType || attempt.assessmentType === 'termly_exam';
  const assessmentLabel = getAssessmentTypeLabel(attempt.assessmentType);
  const maxMarks = attempt.maxMarks || getExamMaxMarks(exam);
  const examScore = roundScore(attempt.examScore);
  const testScore = isTermly ? roundScore(broadsheet?.testScore ?? 0) : 0;
  const totalScore = isTermly ? roundScore(examScore + testScore) : examScore;
  const examPercentage = Math.round((examScore / Math.max(1, maxMarks)) * 100);
  const grade = computeGrade(isTermly ? totalScore : examPercentage);
  const remark = getGradeRemark(grade);

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to Results
        </button>
        <div className="flex items-center gap-3">
          {questions && questions.length > 0 && (
            <button
              type="button"
              onClick={() => setShowReview((prev) => !prev)}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-lg transition-colors whitespace-nowrap shrink-0"
            >
              {showReview ? 'Hide Question Breakdown' : 'Review Answers'}
            </button>
          )}
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-blue-700 hover:bg-blue-800 rounded-lg transition-colors whitespace-nowrap shrink-0"
          >
            <Printer className="w-4 h-4" />
            Print Result Slip
          </button>
        </div>
      </div>

      {/* Printable Official Result Slip */}
      <article className="print-sheet bg-white border border-slate-200 rounded-xl p-8 max-w-4xl mx-auto">
        <header className="border-b-2 border-slate-900 pb-6 mb-6 flex flex-col sm:flex-row sm:items-end justify-between gap-4">
          <div>
            <p className="text-xs font-semibold tracking-wider text-blue-700 uppercase">
              Meridian CBT Examination Board
            </p>
            <h1 className="font-display text-2xl font-bold text-slate-900 mt-1">
              {isTermly ? 'Official Student Examination Result Slip' : `Official ${assessmentLabel} Result Slip`}
            </h1>
            <p className="text-sm text-slate-600 mt-0.5">
              {attempt.term} · {assessmentLabel} Record
            </p>
          </div>
          <div className="text-left sm:text-right text-xs text-slate-600 tabular-nums">
            <p className="font-medium text-slate-900">Slip Reference: {attempt.id.slice(0, 14)}</p>
            <p>Submitted: {formatTimestamp(attempt.submittedAt)}</p>
          </div>
        </header>

        {/* Candidate Particulars */}
        <section className="grid grid-cols-2 sm:grid-cols-4 gap-4 pb-6 mb-6 border-b border-slate-200 text-sm">
          <div>
            <p className="text-xs text-slate-500">Candidate Name</p>
            <p className="font-semibold text-slate-900 mt-0.5">{attempt.studentName}</p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Class</p>
            <p className="font-semibold text-slate-900 mt-0.5">{attempt.classId}</p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Subject & Paper</p>
            <p className="font-semibold text-slate-900 mt-0.5">{attempt.subject}</p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Term</p>
            <p className="font-medium text-slate-900 mt-0.5">{attempt.term}</p>
          </div>
        </section>

        {/* Assessment Score Table */}
        <section className="mb-8">
          <h2 className="font-display text-sm font-semibold text-slate-900 mb-3">
            {isTermly
              ? 'Score Summary (70 Exam + 30 Test = 100 Total)'
              : `${assessmentLabel} Score Summary (${maxMarks} Marks)`}
          </h2>
          <div className="overflow-x-auto border border-slate-200 rounded-lg">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-600">
                <tr>
                  <th className="py-3 px-4">Assessment Component</th>
                  <th className="py-3 px-4">Details</th>
                  <th className="py-3 px-4 text-right">Max Marks</th>
                  <th className="py-3 px-4 text-right">Score Obtained</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 tabular-nums">
                <tr>
                  <td className="py-3.5 px-4 font-medium text-slate-900">
                    {assessmentLabel} ({attempt.examTitle})
                  </td>
                  <td className="py-3.5 px-4 text-slate-600">
                    {attempt.correctCount} of {attempt.totalQuestions} questions equivalent ({examPercentage}%) · Time used {formatDuration(attempt.durationUsedSeconds)}
                    {attempt.submissionReason === 'closed_by_teacher'
                      ? ' · Closed by teacher/invigilator'
                      : attempt.autoSubmitted
                      ? ' · Auto-submitted on time expiry'
                      : ''}
                  </td>
                  <td className="py-3.5 px-4 text-right font-mono text-slate-600">
                    {maxMarks.toFixed(1)}
                  </td>
                  <td className="py-3.5 px-4 text-right font-mono font-semibold text-slate-900">
                    {examScore.toFixed(1)}
                  </td>
                </tr>
                {isTermly && (
                  <tr>
                    <td className="py-3.5 px-4 font-medium text-slate-900">
                      Continuous Assessment (Class Test)
                    </td>
                    <td className="py-3.5 px-4 text-slate-600">
                      {broadsheet ? 'Recorded on class broadsheet by subject teacher' : 'Awaiting teacher test score entry'}
                    </td>
                    <td className="py-3.5 px-4 text-right font-mono text-slate-600">30.0</td>
                    <td className="py-3.5 px-4 text-right font-mono font-semibold text-slate-900">
                      {testScore.toFixed(1)}
                    </td>
                  </tr>
                )}
                <tr className="bg-slate-50 font-semibold">
                  <td className="py-4 px-4 text-slate-900">
                    {isTermly ? 'Combined Academic Total' : 'Overall Standing'}
                  </td>
                  <td className="py-4 px-4 text-slate-700">
                    Grade: <span className="font-mono text-blue-700">{grade}</span> — {remark} ({isTermly ? `${totalScore.toFixed(1)}%` : `${examPercentage}%`})
                  </td>
                  <td className="py-4 px-4 text-right font-mono text-slate-700">
                    {isTermly ? '100.0' : maxMarks.toFixed(1)}
                  </td>
                  <td className="py-4 px-4 text-right font-mono text-lg text-blue-700">
                    {totalScore.toFixed(1)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </section>

        {/* Verification & Grading Scale Footer */}
        <footer className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-6 border-t border-slate-200 text-xs text-slate-600">
          <div>
            <p className="font-semibold text-slate-800 mb-1">Grading Scale</p>
            <p className="tabular-nums">
              A: 75–100 (Distinction) · B: 65–74 (Very Good) · C: 50–64 (Credit) · D: 45–49 (Pass) · E: 40–44 (Fair) · F: 0–39 (Fail)
            </p>
          </div>
          <div className="sm:text-right flex flex-col justify-end">
            <p className="font-medium text-slate-800">Verified Electronic Transcript</p>
            <p>
              {isTermly
                ? `Automatically recorded into ${attempt.classId} ${attempt.subject} Broadsheet`
                : `Recorded on Student ${assessmentLabel} Log (${attempt.classId} · ${attempt.subject})`}
            </p>
          </div>
        </footer>
      </article>

      {/* Optional On-Screen Answer Review */}
      {showReview && questions && questions.length > 0 && (
        <section className="no-print bg-white border border-slate-200 rounded-xl p-6 max-w-4xl mx-auto space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-lg font-semibold text-slate-900">
                Question-by-Question Review
              </h2>
              {attempt.aiFeedback && (
                <p className="text-xs text-slate-600 mt-0.5">
                  Auto-Grading Note: {attempt.aiFeedback}
                </p>
              )}
            </div>
            {exam?.comprehensionPassage?.trim() && (
              <button
                type="button"
                onClick={() => setShowPassageInReview((prev) => !prev)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-lg whitespace-nowrap shrink-0"
              >
                <BookOpen className="w-3.5 h-3.5" />
                {showPassageInReview ? 'Hide Passage' : 'View Comprehension Passage'}
              </button>
            )}
          </div>

          {showPassageInReview && exam?.comprehensionPassage?.trim() && (
            <div className="p-4 rounded-xl border border-slate-200 bg-slate-50 space-y-2">
              <p className="text-xs font-bold text-slate-900 uppercase tracking-wide">
                {exam.passageTitle?.trim() || 'Comprehension Passage'}
              </p>
              <div className="text-sm text-slate-800 whitespace-pre-wrap leading-relaxed max-h-64 overflow-y-auto">
                {exam.comprehensionPassage}
              </div>
            </div>
          )}

          <div className="divide-y divide-slate-200">
            {questions.map((q, idx) => {
              const rawAns = attempt.answers[idx];
              const isWritten = q.questionType === 'written';
              const isGap = q.questionType === 'fill_in_gap';
              const hasItemPts =
                Array.isArray(attempt.itemPoints) && typeof attempt.itemPoints[idx] === 'number';
              const pts = hasItemPts
                ? attempt.itemPoints![idx]
                : isQuestionAnswerCorrect(q, rawAns)
                ? 1
                : 0;
              const isCorrect = pts >= 0.85;
              const isPartial = !isCorrect && pts >= 0.2;
              const itemFeedback = attempt.itemFeedbacks?.[idx];
              const chosenIdx = isGap || isWritten ? -1 : Number(rawAns ?? -1);
              return (
                <div key={q.id} className="py-4 first:pt-0 last:pb-0">
                  <div className="flex items-start justify-between gap-4 mb-2">
                    <p className="text-sm font-medium text-slate-900">
                      <span className="font-mono text-slate-500 mr-2">{idx + 1}.</span>
                      {q.prompt}
                    </p>
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap shrink-0 ${
                        isCorrect
                          ? 'text-emerald-700'
                          : isPartial
                          ? 'text-amber-700'
                          : 'text-red-700'
                      }`}
                    >
                      {isCorrect ? (
                        <>
                          <CheckCircle2 className="w-4 h-4" />
                          Correct ({pts.toFixed(2)})
                        </>
                      ) : isPartial ? (
                        <>
                          <CheckCircle2 className="w-4 h-4" />
                          Partial ({pts.toFixed(2)})
                        </>
                      ) : (
                        <>
                          <XCircle className="w-4 h-4" />
                          Incorrect ({pts.toFixed(2)})
                        </>
                      )}
                    </span>
                  </div>
                  {isWritten ? (
                    <div className="space-y-2 text-xs mb-2">
                      <div
                        className={`px-3.5 py-2.5 rounded-lg border whitespace-pre-wrap leading-relaxed ${
                          isCorrect
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-950'
                            : isPartial
                            ? 'border-amber-300 bg-amber-50 text-amber-950'
                            : 'border-red-300 bg-red-50 text-red-950'
                        }`}
                      >
                        <p className="font-semibold mb-1">Your Written Response:</p>
                        <p>{String(rawAns ?? '').trim() || '(Unanswered)'}</p>
                      </div>
                      {(q.markingScheme || (q.acceptedAnswers && q.acceptedAnswers.length > 0)) && (
                        <div className="px-3.5 py-2.5 rounded-lg border border-slate-200 bg-slate-50 text-slate-800 whitespace-pre-wrap leading-relaxed">
                          <p className="font-semibold mb-1">Teacher Marking Scheme:</p>
                          <p>{q.markingScheme || (q.acceptedAnswers || []).join(' / ')}</p>
                        </div>
                      )}
                    </div>
                  ) : isGap ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs mb-2">
                      <div
                        className={`px-3 py-2 rounded-lg border ${
                          isCorrect
                            ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
                            : isPartial
                            ? 'border-amber-300 bg-amber-50 text-amber-900'
                            : 'border-red-300 bg-red-50 text-red-900'
                        }`}
                      >
                        <span className="font-semibold">Your Answer: </span>
                        <span className="font-mono">{String(rawAns ?? '').trim() || '(Unanswered)'}</span>
                      </div>
                      <div className="px-3 py-2 rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900">
                        <span className="font-semibold">Accepted Answer(s): </span>
                        <span className="font-mono">{(q.acceptedAnswers || []).join(' / ')}</span>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs mb-2">
                      {q.options.map((opt, optIdx) => {
                        const isRightOpt = optIdx === q.correctIndex;
                        const isChosenOpt = optIdx === chosenIdx;
                        return (
                          <div
                            key={optIdx}
                            className={`px-3 py-2 rounded-lg border ${
                              isRightOpt
                                ? 'border-emerald-300 bg-emerald-50 text-emerald-900 font-medium'
                                : isChosenOpt
                                ? 'border-red-300 bg-red-50 text-red-900'
                                : 'border-slate-200 bg-slate-50 text-slate-700'
                            }`}
                          >
                            <span className="font-mono font-semibold mr-2">
                              {['A', 'B', 'C', 'D'][optIdx]}.
                            </span>
                            {opt}
                            {isRightOpt && <span className="ml-2 text-emerald-700">(Correct Answer)</span>}
                            {isChosenOpt && !isRightOpt && <span className="ml-2 text-red-700">(Your Answer)</span>}
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {itemFeedback && (
                    <p className="text-xs text-blue-800 mt-1">
                      <span className="font-medium">Auto-Grading Feedback:</span> {itemFeedback}
                    </p>
                  )}
                  {q.explanation && (
                    <p className="text-xs text-slate-600 mt-1">
                      <span className="font-medium text-slate-800">Explanation:</span> {q.explanation}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
};
