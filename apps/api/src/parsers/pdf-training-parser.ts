import { PDFParse } from "pdf-parse";
import { TextTrainingParser } from "./text-training-parser.js";
import { UnstructuredParseResult } from "./training-parser-types.js";

export class PDFTrainingParser {
  private textParser = new TextTrainingParser();

  async parse(buffer: Buffer, fileName: string): Promise<UnstructuredParseResult> {
    const parser = new PDFParse({ data: buffer });

    try {
      const result = await parser.getText();
      const rawText = result.text.trim();
      if (!rawText) {
        return {
          kind: "unstructured",
          rawText: "",
          pairs: [],
        };
      }

      return this.textParser.parseText(rawText, fileName);
    } finally {
      await parser.destroy();
    }
  }
}
