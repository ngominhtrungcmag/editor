/* This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at http://mozilla.org/MPL/2.0/. */

// The one thing an agent can wait on: a multiple-choice question, pinned
// between the transcript and the composer. Answer, skip, or press Stop.

import { For, Show, createMemo, createSignal } from "solid-js";
import { createStore } from "solid-js/store";

import { Button } from "@/components/ui/button";

import type { PendingRequest, Question } from "@orbital/agent-chat";

const OTHER = "__other__";

type QuestionCardProps = {
  request: PendingRequest;
  onSubmit(answers: Record<string, string[]>): void;
  onSkip(): void;
};

export function QuestionCard(props: QuestionCardProps) {
  // Chosen option labels per question (OTHER stands for the free-text row).
  const [chosen, setChosen] = createStore<Record<string, string[]>>({});
  const [other, setOther] = createStore<Record<string, string>>({});
  const [busy, setBusy] = createSignal(false);

  const answerFor = (question: Question): string[] => {
    const picked = chosen[question.id] ?? [];
    return picked.map((label) => (label === OTHER ? (other[question.id] ?? "").trim() : label)).filter(Boolean);
  };

  const complete = createMemo(() => props.request.questions.every((question) => answerFor(question).length > 0));

  const submit = () => {
    if (!complete() || busy()) return;
    setBusy(true);
    props.onSubmit(Object.fromEntries(props.request.questions.map((question) => [question.id, answerFor(question)])));
  };

  const pick = (question: Question, label: string) => {
    if (question.multiSelect) {
      const current = chosen[question.id] ?? [];
      setChosen(question.id, current.includes(label) ? current.filter((entry) => entry !== label) : [...current, label]);
      return;
    }
    setChosen(question.id, [label]);
    // One single-choice question submits on click; "Other" needs its text first.
    if (props.request.questions.length === 1 && label !== OTHER) {
      queueMicrotask(submit);
    }
  };

  const isPicked = (question: Question, label: string) => (chosen[question.id] ?? []).includes(label);

  return (
    <section
      aria-label="Agent question"
      class="mx-4 mb-2 flex max-h-[50vh] shrink-0 flex-col rounded-xl border border-border bg-secondary"
    >
      <div class="flex shrink-0 items-center justify-between gap-3 border-b border-border px-3 py-2.5">
        <div class="flex min-w-0 items-center gap-2">
          <span class="grid size-6 shrink-0 place-items-center rounded-md bg-tertiary text-tertiary-foreground">
            <span aria-hidden="true" class="text-[11px] font-600">?</span>
          </span>
          <div class="min-w-0">
            <p class="truncate text-[12px] font-500 text-foreground">Agent needs your choice</p>
            <p class="text-[10px] text-muted-foreground">
              {props.request.questions.length === 1 ? "Choose an option to continue" : `${props.request.questions.length} questions waiting for you`}
            </p>
          </div>
        </div>
        <span class="shrink-0 rounded bg-input px-1.5 py-0.5 text-[10px] font-450 text-muted-foreground">ACP</span>
      </div>
      <div class="flex min-h-0 flex-col gap-4 overflow-y-auto p-3">
        <For each={props.request.questions}>
          {(question) => (
            <fieldset class="flex flex-col gap-1.5">
              <legend class="mb-1 max-w-full text-[12px] leading-5 text-foreground">{question.question}</legend>
              <Show when={question.header}>
                <p class="order-first mb-0.5 text-[10px] uppercase tracking-wide text-muted-foreground">{question.header}</p>
              </Show>
              <div class="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                <For each={question.options}>
                  {(option) => (
                    <label class="relative flex min-h-10 cursor-pointer items-start gap-2 rounded-lg border border-border-input bg-input/60 p-2.5 text-foreground transition-colors hover:bg-secondary-hover has-[:checked]:border-ring has-[:checked]:bg-tertiary has-[:checked]:text-tertiary-foreground has-[:focus-visible]:ring-1 has-[:focus-visible]:ring-ring">
                      <input
                        type={question.multiSelect ? "checkbox" : "radio"}
                        name={question.id}
                        class="mt-0.5 size-3 shrink-0 accent-primary"
                        checked={isPicked(question, option.label)}
                        onChange={() => pick(question, option.label)}
                      />
                      <span class="flex min-w-0 flex-col">
                        <span class="text-[12px] font-450 leading-5">{option.label}</span>
                        <Show when={option.description}>
                          <span class="whitespace-pre-line text-[11px] leading-4 opacity-80">{option.description}</span>
                        </Show>
                      </span>
                    </label>
                  )}
                </For>
              </div>
              <Show when={question.allowOther || question.options.length === 0}>
                <div class="flex items-start gap-2 rounded-lg border border-border-input bg-input/60 p-2.5 has-[:focus-within]:border-ring has-[:focus-within]:ring-1 has-[:focus-within]:ring-ring">
                  <Show when={question.options.length > 0}>
                    <input
                      type={question.multiSelect ? "checkbox" : "radio"}
                      name={question.id}
                      class="mt-0.5 size-3 shrink-0 accent-primary"
                      checked={isPicked(question, OTHER)}
                      onChange={() => pick(question, OTHER)}
                    />
                  </Show>
                  <div class="flex min-w-0 flex-1 flex-col gap-1">
                    <Show when={question.options.length > 0}>
                      <span class="text-[12px] leading-5 text-foreground">Other</span>
                    </Show>
                    <input
                      type={question.secret ? "password" : "text"}
                      aria-label={question.secret ? "Secret answer" : "Other answer"}
                      class="h-7 w-full rounded-md border border-border bg-background px-2 text-[12px] text-foreground outline-none placeholder:text-muted-foreground focus:border-border-input"
                      placeholder={question.secret ? "Enter the secret" : "Type a different answer…"}
                      value={other[question.id] ?? ""}
                      onFocus={() => question.options.length > 0 && !isPicked(question, OTHER) && setChosen(question.id, question.multiSelect ? [...(chosen[question.id] ?? []), OTHER] : [OTHER])}
                      onInput={(event) => {
                        setOther(question.id, event.currentTarget.value);
                        if (question.options.length === 0) setChosen(question.id, [OTHER]);
                      }}
                      onKeyDown={(event) => {
                        event.stopPropagation();
                        if (event.key === "Enter" && !event.isComposing) {
                          event.preventDefault();
                          submit();
                        }
                      }}
                      onKeyUp={(event) => event.stopPropagation()}
                    />
                  </div>
                </div>
              </Show>
            </fieldset>
          )}
        </For>
      </div>
      <div class="flex shrink-0 items-center justify-between gap-2 border-t border-border p-2">
        <span class="text-[10px] text-muted-foreground">You can skip and answer later</span>
        <div class="flex shrink-0 items-center gap-1">
          <Button variant="secondary" onClick={props.onSkip} disabled={busy()}>
            Skip
          </Button>
          <Button onClick={submit} disabled={!complete() || busy()}>
            Continue
          </Button>
        </div>
      </div>
    </section>
  );
}
