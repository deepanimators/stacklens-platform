import mammoth from "mammoth";
import { TextTrainingParser } from "./text-training-parser.js";
import { UnstructuredParseResult } from "./training-parser-types.js";

export class DocxTrainingParser {
  private textParser = new TextTrainingParser();

  async parse(buffer: Buffer, fileName: string): Promise<UnstructuredParseResult> {
    const result = await mammoth.extractRawText({ buffer });
    return this.textParser.parseText(result.value, fileName);
  }
}
