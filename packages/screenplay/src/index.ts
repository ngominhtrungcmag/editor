/** Version of the screenplay document contract. */
export const SCREENPLAY_MODEL_VERSION = 1 as const

export interface SourcePosition {
  line: number
  column: number
}

export interface SourceRange {
  start: SourcePosition
  end: SourcePosition
}

export type ScriptBlockType =
  | 'scene-heading'
  | 'action'
  | 'character'
  | 'dialogue'
  | 'parenthetical'
  | 'transition'
  | 'note'
  | 'unknown'

export interface ScriptBlockBase {
  type: ScriptBlockType
  sourceRange: SourceRange
  /** Original text for diagnostics and lossless handling of unsupported syntax. */
  raw: string
}

export interface SceneHeadingBlock extends ScriptBlockBase {
  type: 'scene-heading'
  text: string
  sceneNumber?: string
}

export interface ActionBlock extends ScriptBlockBase {
  type: 'action'
  text: string
}

export interface CharacterBlock extends ScriptBlockBase {
  type: 'character'
  name: string
}

export interface DialogueBlock extends ScriptBlockBase {
  type: 'dialogue'
  text: string
}

export interface ParentheticalBlock extends ScriptBlockBase {
  type: 'parenthetical'
  text: string
}

export interface TransitionBlock extends ScriptBlockBase {
  type: 'transition'
  text: string
}

export interface NoteBlock extends ScriptBlockBase {
  type: 'note'
  text: string
}

/** A syntactic construct not represented by the v1 screenplay model. */
export interface UnknownBlock extends ScriptBlockBase {
  type: 'unknown'
  text: string
}

export type ScriptBlock =
  | SceneHeadingBlock
  | ActionBlock
  | CharacterBlock
  | DialogueBlock
  | ParentheticalBlock
  | TransitionBlock
  | NoteBlock
  | UnknownBlock

export interface ScriptScene {
  id: string
  heading: SceneHeadingBlock
  blocks: ScriptBlock[]
  sourceRange: SourceRange
}

export interface ScriptDocument {
  modelVersion: typeof SCREENPLAY_MODEL_VERSION
  blocks: ScriptBlock[]
  scenes: ScriptScene[]
  /** Original source is retained for callers that need provenance. */
  source: string
}

export type DiagnosticSeverity = 'warning' | 'error'

export interface ScreenplayDiagnostic {
  code: string
  message: string
  line: number
  column: number
  blockType: ScriptBlockType
  remediation: string
  severity: DiagnosticSeverity
}

export interface ParseFountainResult {
  document: ScriptDocument
  diagnostics: ScreenplayDiagnostic[]
}

const SCENE_HEADING = /^(?:\.)?(?:INT|EXT|EST|I\/E|INT\.?\/EXT)\s*\./i
const TRANSITION = /^(?:FADE(?: IN| OUT)?[.:]|CUT(?: TO)?[.:]|SMASH CUT TO:|MATCH CUT TO:|DISSOLVE TO:|WIPE TO:|[A-Z0-9][A-Z0-9 '\-]* TO:)$/
const CHARACTER = /^(?:@)?[A-Z][A-Z0-9 ._\-']*(?:\s*\([^)]*\))?$/
const SCENE_NUMBER = /\s+#([^#]+)#\s*$/

function splitLines(source: string): string[] {
  return source.split(/\r\n|\n|\r/)
}

function rangeFor(startLine: number, lines: string[], endLine = startLine): SourceRange {
  const first = lines[0] ?? ''
  const last = lines[lines.length - 1] ?? first
  const leadingWhitespace = first.search(/\S/)
  return {
    start: { line: startLine, column: leadingWhitespace >= 0 ? leadingWhitespace + 1 : 1 },
    end: { line: endLine, column: last.length + 1 },
  }
}

function makeBlock<T extends ScriptBlock>(block: T, startLine: number, lines: string[], endLine = startLine): T {
  return { ...block, raw: lines.join('\n'), sourceRange: rangeFor(startLine, lines, endLine) }
}

function isBlank(line: string): boolean {
  return line.trim().length === 0
}

function isSceneHeading(line: string): boolean {
  return SCENE_HEADING.test(line.trim())
}

function isTransition(line: string): boolean {
  const text = line.trim()
  return TRANSITION.test(text) || (text === text.toUpperCase() && / TO:$/.test(text))
}

function isCharacter(line: string): boolean {
  const text = line.trim()
  if (!text || isSceneHeading(text) || isTransition(text)) return false
  return CHARACTER.test(text) && /[A-Z]/.test(text)
}

function isUnsupportedSyntax(line: string): boolean {
  const text = line.trim()
  return text.startsWith('~') || text.startsWith('>') || text.startsWith('/*') || text.startsWith('*/')
}

function diagnostic(
  code: string,
  message: string,
  line: number,
  column: number,
  blockType: ScriptBlockType,
  remediation: string,
  severity: DiagnosticSeverity = 'warning',
): ScreenplayDiagnostic {
  return { code, message, line, column, blockType, remediation, severity }
}

/** Parse Fountain screenplay text into the v1 screenplay contract. */
export function parseFountain(source: string): ParseFountainResult {
  const lines = splitLines(source)
  const blocks: ScriptBlock[] = []
  const diagnostics: ScreenplayDiagnostic[] = []
  let index = 0

  while (index < lines.length) {
    const line = lines[index] ?? ''
    const lineNumber = index + 1
    if (isBlank(line)) {
      index += 1
      continue
    }

    const trimmed = line.trim()

    if (trimmed.startsWith('[[')) {
      const noteLines = [line]
      let end = index
      while (end < lines.length && !noteLines.join('\n').includes(']]')) {
        end += 1
        if (end < lines.length) noteLines.push(lines[end] ?? '')
      }
      const noteRaw = noteLines.join('\n')
      const closed = noteRaw.indexOf(']]', 2) >= 0
      const noteText = closed ? noteRaw.slice(noteRaw.indexOf('[[') + 2, noteRaw.indexOf(']]')) : noteRaw.slice(2)
      blocks.push(makeBlock({ type: 'note', text: noteText.trim() } as NoteBlock, lineNumber, noteLines, lineNumber + noteLines.length - 1))
      if (!closed) {
        diagnostics.push(diagnostic('MALFORMED_NOTE', 'Note is not closed with ]].', lineNumber, 1, 'note', 'Close the note with ]].', 'error'))
      }
      index = Math.min(end + 1, lines.length)
      continue
    }

    const explicitTransition = trimmed.startsWith('>') && isTransition(trimmed.slice(1).trim())
    if (explicitTransition) {
      blocks.push(makeBlock({ type: 'transition', text: trimmed.slice(1).trim() } as TransitionBlock, lineNumber, [line]))
      index += 1
      continue
    }

    if (isUnsupportedSyntax(trimmed)) {
      blocks.push(makeBlock({ type: 'unknown', text: line } as UnknownBlock, lineNumber, [line]))
      diagnostics.push(diagnostic('UNKNOWN_SYNTAX', `Unsupported Fountain syntax starts with ${trimmed.slice(0, 2)}.`, lineNumber, 1, 'unknown', 'Preserve this block or convert it to a supported screenplay block before editing.', 'warning'))
      index += 1
      continue
    }

    if (isSceneHeading(trimmed)) {
      const sceneNumber = SCENE_NUMBER.exec(trimmed)?.[1]?.trim()
      blocks.push(makeBlock({ type: 'scene-heading', text: trimmed, ...(sceneNumber ? { sceneNumber } : {}) } as SceneHeadingBlock, lineNumber, [line]))
      index += 1
      continue
    }

    if (isTransition(trimmed)) {
      blocks.push(makeBlock({ type: 'transition', text: trimmed } as TransitionBlock, lineNumber, [line]))
      index += 1
      continue
    }

    if (trimmed.startsWith('(')) {
      const parentheticalLines = [line]
      let end = index
      while (end + 1 < lines.length && !isBlank(lines[end + 1] ?? '') && !(lines[end] ?? '').trim().endsWith(')')) {
        end += 1
        parentheticalLines.push(lines[end] ?? '')
        if ((lines[end] ?? '').trim().endsWith(')')) break
      }
      const parentheticalText = parentheticalLines.join('\n').trim()
      blocks.push(makeBlock({ type: 'parenthetical', text: parentheticalText } as ParentheticalBlock, lineNumber, parentheticalLines, lineNumber + parentheticalLines.length - 1))
      if (!parentheticalText.endsWith(')')) {
        diagnostics.push(diagnostic('MALFORMED_PARENTHETICAL', 'Parenthetical is not closed with ).', lineNumber, 1, 'parenthetical', 'Close the parenthetical with ).', 'error'))
      }
      index = lineNumber - 1 + parentheticalLines.length
      continue
    }

    if (isCharacter(trimmed) && index + 1 < lines.length && !isBlank(lines[index + 1] ?? '')) {
      blocks.push(makeBlock({ type: 'character', name: trimmed.replace(/^@/, '') } as CharacterBlock, lineNumber, [line]))
      index += 1
      while (index < lines.length && !isBlank(lines[index] ?? '')) {
        const dialogueLine = lines[index] ?? ''
        const dialogueNumber = index + 1
        if (dialogueLine.trim().startsWith('(')) {
          blocks.push(makeBlock({ type: 'parenthetical', text: dialogueLine.trim() } as ParentheticalBlock, dialogueNumber, [dialogueLine]))
        } else {
          const dialogueLines = [dialogueLine]
          let end = index + 1
          while (end < lines.length && !isBlank(lines[end] ?? '')) {
            if (isSceneHeading(lines[end] ?? '') || isTransition(lines[end] ?? '') || isCharacter(lines[end] ?? '')) break
            dialogueLines.push(lines[end] ?? '')
            end += 1
          }
          blocks.push(makeBlock({ type: 'dialogue', text: dialogueLines.join('\n').trim() } as DialogueBlock, dialogueNumber, dialogueLines, dialogueNumber + dialogueLines.length - 1))
          index = end
          continue
        }
        index += 1
      }
      continue
    }

    const actionLines = [line]
    let end = index + 1
    while (end < lines.length && !isBlank(lines[end] ?? '')) {
      const candidate = lines[end] ?? ''
      if (isSceneHeading(candidate) || isTransition(candidate) || isCharacter(candidate) || candidate.trim().startsWith('[[')) break
      actionLines.push(candidate)
      end += 1
    }
    blocks.push(makeBlock({ type: 'action', text: actionLines.join('\n').trim() } as ActionBlock, lineNumber, actionLines, lineNumber + actionLines.length - 1))
    index = end
  }

  const scenes: ScriptScene[] = []
  let current: ScriptScene | undefined
  for (const block of blocks) {
    if (block.type === 'scene-heading') {
      if (current) scenes.push(current)
      current = { id: `scene-${scenes.length + 1}`, heading: block, blocks: [], sourceRange: block.sourceRange }
    } else if (current) {
      current.blocks.push(block)
      current.sourceRange = { start: current.sourceRange.start, end: block.sourceRange.end }
    }
  }
  if (current) scenes.push(current)

  return { document: { modelVersion: SCREENPLAY_MODEL_VERSION, blocks, scenes, source }, diagnostics }
}

function blockText(block: ScriptBlock): string {
  switch (block.type) {
    case 'scene-heading':
    case 'action':
    case 'transition':
      return block.text
    case 'character':
      return block.name
    case 'dialogue':
      return block.text
    case 'parenthetical':
      return block.text
    case 'note':
      return `[[${block.text}]]`
    case 'unknown':
      return block.raw || block.text
  }
}

/** Serialize a screenplay document to Fountain syntax. */
export function serializeFountain(document: ScriptDocument): string {
  const output: string[] = []
  for (let index = 0; index < document.blocks.length; index += 1) {
    const block = document.blocks[index]
    if (!block) continue
    const text = blockText(block)
    const previous = document.blocks[index - 1]
    const dialogueRun = previous && ((block.type === 'dialogue' && (previous.type === 'character' || previous.type === 'parenthetical' || previous.type === 'dialogue')) || (block.type === 'parenthetical' && previous.type === 'character'))
    if (output.length > 0) output.push(dialogueRun ? '\n' : '\n\n')
    output.push(text)
  }
  return output.join('')
}
