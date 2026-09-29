/** Generic human-input abstraction. Everything that used to talk to
 * readline directly (escalation prompts, confirmation gates, param
 * collection) now goes through this instead, so the same logic can be
 * backed by either a plain CLI or the web operator console without
 * duplicating it. */

export interface ChoiceOption {
  id: string;
  label: string;
}

export interface AskOptions {
  prompt: string;
  choices?: ChoiceOption[];
  textInput?: { label: string; sensitive?: boolean; submitLabel?: string };
}

export interface AskResult {
  choice?: string;
  text?: string;
}

export interface FormField {
  name: string;
  label: string;
  sensitive?: boolean;
}

export interface InputChannel {
  notify(message: string, kind?: "info" | "error" | "success"): void;
  ask(options: AskOptions): Promise<AskResult>;
  askForm(prompt: string, fields: FormField[]): Promise<Record<string, string>>;
}

let active: InputChannel | null = null;

export function setInputChannel(channel: InputChannel): void {
  active = channel;
}

export function getInputChannel(): InputChannel {
  if (!active) {
    throw new Error(
      "No InputChannel configured - call setInputChannel(createCliChannel()) (or the web one) at process startup, before anything else runs."
    );
  }
  return active;
}
