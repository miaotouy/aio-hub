import { describe, expect, it } from "vitest";
import {
  buildAnthropicMessagesRequest,
  buildOpenAiCompatibleRequest,
  buildOpenAiResponsesRequest,
  type LlmRequest,
  type ProviderProfile,
  type WireRequest,
} from "../src";
import { documentFilename } from "../src/providers/media-input";

const openAiProfile: ProviderProfile = {
  provider: "openai-compatible",
  baseUrl: "https://api.example.com",
  apiKey: "secret-key",
};

const anthropicProfile: ProviderProfile = {
  provider: "claude",
  baseUrl: "https://api.anthropic.com",
  apiKey: "secret-key",
};

const responsesProfile: ProviderProfile = {
  provider: "openai-responses",
  baseUrl: "https://api.example.com",
  apiKey: "secret-key",
};

function singlePartRequest(
  part: LlmRequest["messages"][number]["content"]
): LlmRequest {
  return {
    model: "test-model",
    maxTokens: 64,
    messages: [{ role: "user", content: part }],
  };
}

function jsonBody<T>(wire: WireRequest): T {
  if (!wire.body || wire.body.kind !== "json") {
    throw new Error("expected a json wire body");
  }
  return wire.body.value as unknown as T;
}

type MessageContent = Array<Record<string, unknown>>;

function openAiMessageContent(wire: WireRequest): MessageContent {
  return jsonBody<{ messages: Array<{ content: MessageContent }> }>(wire)
    .messages[0].content;
}

function responsesInputContent(wire: WireRequest): MessageContent {
  return jsonBody<{ input: Array<{ content: MessageContent }> }>(wire).input[0]
    .content;
}

function anthropicMessageContent(wire: WireRequest): MessageContent {
  return jsonBody<{ messages: Array<{ content: MessageContent }> }>(wire)
    .messages[0].content;
}

describe("media input wire normalization", () => {
  it.each([
    ["audio/x-wav", "wav", "audio/wav"],
    ["audio/mpeg", "mp3", "audio/mpeg"],
    ["audio/x-m4a", "mp4", "audio/mp4"],
    ["audio/ogg; codecs=opus", "ogg", "audio/ogg"],
    ["audio/x-flac", "flac", "audio/flac"],
    ["audio/webm", "webm", "audio/webm"],
    ["audio/matroska", "mka", "audio/matroska"],
    ["audio/mp2t", "mp2t", "audio/mp2t"],
  ])(
    "keeps the bytes and format of %s for both OpenAI APIs",
    (mime, format, wireMime) => {
      const url = "data:" + mime + ";base64,AQID";
      const request = singlePartRequest([
        { type: "audio", source: url },
        { type: "audio", source: { data: url } },
        { type: "audio", mediaType: mime, source: "BAUG" },
        { type: "audio", source: { data: "BwgJ", media_type: mime } },
      ]);
      const bytes = ["AQID", "AQID", "BAUG", "BwgJ"];
      expect(
        openAiMessageContent(
          buildOpenAiCompatibleRequest(openAiProfile, request)
        )
      ).toEqual(
        bytes.map((data) => ({
          type: "input_audio",
          input_audio: { data, format },
        }))
      );
      expect(
        responsesInputContent(
          buildOpenAiResponsesRequest(responsesProfile, request)
        )
      ).toEqual(
        bytes.map((data) => ({
          type: "input_audio",
          audio_url: "data:" + wireMime + ";base64," + data,
        }))
      );
    }
  );

  it("reports an empty audio data URL instead of sending a text-only request", () => {
    const request = singlePartRequest([
      { type: "text", text: "Listen" },
      { type: "audio", source: "data:audio/ogg;base64," },
    ]);
    expect(() =>
      buildOpenAiResponsesRequest(responsesProfile, request)
    ).toThrow(/Base64/);
    expect(() => buildOpenAiCompatibleRequest(openAiProfile, request)).toThrow(
      /Base64/
    );
  });

  it("derives document filenames from explicit names or MIME types", () => {
    expect(documentFilename({ filename: "notes.txt" }, "text/plain")).toBe(
      "notes.txt"
    );
    expect(documentFilename(undefined, "application/pdf")).toBe("document.pdf");
    expect(
      documentFilename(
        undefined,
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
      )
    ).toBe("document.docx");
    expect(documentFilename(undefined, "text/csv")).toBe("document.csv");
    expect(documentFilename(undefined, "application/x-custom")).toBe(
      "document.x-custom"
    );
  });

  it("emits the standard OpenAI file shape for non-PDF documents with a MIME-derived filename", () => {
    const wire = buildOpenAiCompatibleRequest(
      openAiProfile,
      singlePartRequest([
        {
          type: "document",
          mediaType: "text/csv",
          source: {
            type: "base64",
            media_type: "text/csv",
            data: "aGVsbG8=",
            filename: "data.csv",
          },
        },
      ])
    );
    const content = openAiMessageContent(wire);

    expect(content).toEqual([
      {
        type: "file",
        file: {
          filename: "data.csv",
          file_data: "data:text/csv;base64,aGVsbG8=",
        },
      },
    ]);
  });

  it("keeps image-typed document parts as image_url", () => {
    const wire = buildOpenAiCompatibleRequest(
      openAiProfile,
      singlePartRequest([
        {
          type: "document",
          mediaType: "image/png",
          source: {
            type: "base64",
            media_type: "image/png",
            data: "aW1n",
          },
        },
      ])
    );
    const content = openAiMessageContent(wire);

    expect(content).toEqual([
      { type: "image_url", image_url: { url: "data:image/png;base64,aW1n" } },
    ]);
  });

  it("no longer drops Anthropic audio and video parts silently", () => {
    const wire = buildAnthropicMessagesRequest(
      anthropicProfile,
      singlePartRequest([
        {
          type: "text",
          text: "listen",
        },
        {
          type: "audio",
          mediaType: "audio/wav",
          source: {
            type: "base64",
            media_type: "audio/wav",
            data: "d2F2",
          },
        },
        {
          type: "video",
          mediaType: "video/mp4",
          source: {
            type: "base64",
            media_type: "video/mp4",
            data: "bXA0",
          },
        },
      ])
    );
    const blocks = anthropicMessageContent(wire);

    expect(blocks).toHaveLength(3);
    expect(blocks[1]).toEqual({
      type: "text",
      text: "[content omitted: audio input (audio/wav) is not supported by anthropic-messages]",
    });
    expect(blocks[2]).toEqual({
      type: "text",
      text: "[content omitted: video input (video/mp4) is not supported by anthropic-messages]",
    });
  });

  it("preserves Responses audio file references alongside text", () => {
    const wire = buildOpenAiResponsesRequest(
      responsesProfile,
      singlePartRequest([
        { type: "text", text: "Listen" },
        { type: "audio", source: { file_id: "file-123" } },
      ])
    );
    expect(responsesInputContent(wire)).toEqual([
      { type: "input_text", text: "Listen" },
      { type: "input_audio", file_id: "file-123" },
    ]);
  });

  it("derives Responses input_file filenames from MIME instead of assuming PDF", () => {
    const wire = buildOpenAiResponsesRequest(
      responsesProfile,
      singlePartRequest([
        {
          type: "document",
          mediaType: "text/markdown",
          source: {
            data: "IyBIZWxsbw==",
            contentType: "text/markdown",
            displayName: "readme.md",
          },
        },
      ])
    );
    const content = responsesInputContent(wire);

    expect(content).toEqual([
      {
        type: "input_file",
        filename: "readme.md",
        file_data: "data:text/markdown;base64,IyBIZWxsbw==",
      },
    ]);
  });
});
