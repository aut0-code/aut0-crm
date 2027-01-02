import { googleError, SYNTHETIC_MARKER } from "./fakeGmail.ts";

const DRIVE_ORIGIN = "https://www.googleapis.com";
const FILE_PATH = /^\/drive\/v3\/files\/([^/]+)$/;
const DEFAULT_FIELDS = "id,name,mimeType";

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
}

interface FakeDrive {
  fetch: typeof fetch;
  requests: readonly FakeDriveRequest[];
  addFile(file: FakeDriveFile, idInPath?: string): void;
  acceptToken(token: string): void;
  failNext(status: number): void;
}

export const createFakeDrive = (initialToken: string): FakeDrive => {
  const files = new Map<string, FakeDriveFile>();
  const requests: FakeDriveRequest[] = [];
  let acceptedToken = initialToken;
  let nextFailure: number | undefined;

  const fakeFetch: typeof fetch = async (input, init) => {
    const { method, url: href, headers } = new Request(input, init);
    const url = new URL(href);
    const token = headers.get("Authorization")?.replace(/^Bearer /, "") ?? "";
    requests.push({ method, url, token });

    const fileId = FILE_PATH.exec(url.pathname)?.[1];
    if (method !== "GET" || url.origin !== DRIVE_ORIGIN || !fileId) {
      throw new Error("The fake Drive only reads one file by its ID");
    }
    if (token !== acceptedToken) return googleError(401);
    if (nextFailure !== undefined) {
      const status = nextFailure;
      nextFailure = undefined;
      return googleError(status);
    }
    const file = files.get(fileId);
    if (!file) return googleError(404);

    const fields = (url.searchParams.get("fields") ?? DEFAULT_FIELDS).split(
      ",",
    );
    return Response.json(
      Object.fromEntries(
        Object.entries({ ...file, description: SYNTHETIC_MARKER }).filter(
          ([name]) => fields.includes(name),
        ),
      ),
    );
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
  };
};
