import { googleError, SYNTHETIC_MARKER } from "./fakeGmail.ts";

const DRIVE_ORIGIN = "https://www.googleapis.com";
const FILES_PATH = "/drive/v3/files";
const GENERATE_IDS_PATH = `${FILES_PATH}/generateIds`;
const FILE_PATH = /^\/drive\/v3\/files\/([^/]+)$/;
const DEFAULT_FIELDS = "id,name,mimeType";
const DEFAULT_ID_COUNT = 10;
const FOLDER_MIME_TYPE = "application/vnd.google-apps.folder";

interface FakeDriveFile {
  id: string;
  name: string;
  mimeType: string;
  webViewLink?: string;
  trashed: boolean;
}

interface FakeDriveRequest {
  method: string;
  url: URL;
  token: string;
  body?: unknown;
}

interface FakeDrive {
  fetch: typeof fetch;
  requests: readonly FakeDriveRequest[];
  addFile(file: FakeDriveFile, idInPath?: string): void;
  acceptToken(token: string): void;
  failNext(status: number): void;
  folders(): FakeDriveFile[];
  loseNextCreateAnswer(): void;
}

const parseBody = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const answerFile = (file: FakeDriveFile, { searchParams }: URL) => {
  const fields = (searchParams.get("fields") ?? DEFAULT_FIELDS).split(",");
  return Response.json(
    Object.fromEntries(
      Object.entries({ ...file, description: SYNTHETIC_MARKER }).filter(
        ([name]) => fields.includes(name),
      ),
    ),
  );
};

export const createFakeDrive = (initialToken: string): FakeDrive => {
  const files = new Map<string, FakeDriveFile>();
  const requests: FakeDriveRequest[] = [];
  let acceptedToken = initialToken;
  let nextFailure: number | undefined;
  let losesNextCreateAnswer = false;
  let generatedIds = 0;

  const generateIds = ({ searchParams }: URL) => {
    const count = Number(searchParams.get("count") ?? DEFAULT_ID_COUNT);
    const space = searchParams.get("space") ?? "drive";
    if (!Number.isInteger(count) || count < 1 || space !== "drive") {
      return googleError(400);
    }
    const ids = Array.from(
      { length: count },
      () => `synthetic-folder-${++generatedIds}`,
    );
    return Response.json({ kind: "drive#generatedIds", space, ids });
  };

  const createFolder = (body: unknown, url: URL) => {
    const { id, name, mimeType } = (body ?? {}) as Record<string, unknown>;
    if (
      typeof id !== "string" ||
      !id ||
      typeof name !== "string" ||
      !name ||
      mimeType !== FOLDER_MIME_TYPE
    ) {
      return googleError(400);
    }
    if (files.has(id)) return googleError(409, { reason: "duplicate" });

    const folder = {
      id,
      name,
      mimeType,
      webViewLink: `https://drive.google.com/drive/folders/${id}`,
      trashed: false,
    };
    files.set(id, folder);
    if (losesNextCreateAnswer) {
      losesNextCreateAnswer = false;
      throw new Error(`${SYNTHETIC_MARKER} connection lost`);
    }
    return answerFile(folder, url);
  };

  const fakeFetch: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const { method } = request;
    const url = new URL(request.url);
    const token =
      request.headers.get("Authorization")?.replace(/^Bearer /, "") ?? "";
    const isCreate = method === "POST" && url.pathname === FILES_PATH;
    const body = isCreate ? parseBody(await request.text()) : undefined;
    requests.push({ method, url, token, ...(isCreate && { body }) });

    const fileId =
      method === "GET" ? FILE_PATH.exec(url.pathname)?.[1] : undefined;
    if (url.origin !== DRIVE_ORIGIN || !(isCreate || fileId)) {
      throw new Error(
        "The fake Drive only reads one file by its ID, generates IDs and creates folders",
      );
    }
    if (token !== acceptedToken) return googleError(401);
    if (nextFailure !== undefined) {
      const status = nextFailure;
      nextFailure = undefined;
      return googleError(status);
    }
    if (isCreate) return createFolder(body, url);
    if (url.pathname === GENERATE_IDS_PATH) return generateIds(url);
    const file = files.get(fileId!);
    return file ? answerFile(file, url) : googleError(404);
  };

  return {
    fetch: fakeFetch,
    requests,
    addFile(file, idInPath = file.id) {
      files.set(idInPath, file);
    },
    acceptToken(token) {
      acceptedToken = token;
    },
    failNext(status) {
      nextFailure = status;
    },
    folders: () =>
      [...files.values()].filter(
        ({ mimeType }) => mimeType === FOLDER_MIME_TYPE,
      ),
    loseNextCreateAnswer() {
      losesNextCreateAnswer = true;
    },
  };
};
