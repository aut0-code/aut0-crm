import { page } from "vitest/browser";
import { render } from "vitest-browser-react";
import { StoryWrapper } from "@/test/StoryWrapper";
import type { Db } from "../providers/fakerest/dataGenerator/types";
import { defaultConfiguration } from "../root/defaultConfiguration";
import { SettingsPage } from "./SettingsPage";

const SQUARE_LOGO =
  "data:image/svg+xml,%3csvg%20xmlns='http://www.w3.org/2000/svg'%20width='64'%20height='64'%3e%3cpath%20fill='%23808080'%20d='M0%200h64v64H0z'/%3e%3c/svg%3e";

const CHANNEL_TOLERANCE = 60;

const readPixels = async (src: string) => {
  const image = new Image();
  image.src = src;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d")!;
  context.drawImage(image, 0, 0);
  return context.getImageData(0, 0, canvas.width, canvas.height);
};

const measureInk = (
  { data, width, height }: ImageData,
  isInk: (pixel: number[]) => boolean,
) => {
  const inked = Array.from({ length: width * height }, (_, index) => index)
    .filter((index) => isInk([...data.slice(index * 4, index * 4 + 4)]))
    .map((index) => ({ x: index % width, y: Math.floor(index / width) }));
  const span = (values: number[]) =>
    values.reduce((a, b) => Math.max(a, b)) -
    values.reduce((a, b) => Math.min(a, b)) +
    1;
  return {
    width: span(inked.map(({ x }) => x)),
    height: span(inked.map(({ y }) => y)),
  };
};

const measureArtwork = async (image: HTMLImageElement) =>
  measureInk(await readPixels(image.src), ([, , , alpha]) => alpha > 127);

const measurePainted = async (image: HTMLImageElement) => {
  const [background] = getComputedStyle(image.parentElement!)
    .backgroundColor.match(/\d+/g)!
    .map(Number);
  const screenshot = await page.screenshot({
    element: image,
    base64: true,
    save: false,
  });
  return measureInk(
    await readPixels(`data:image/png;base64,${screenshot}`),
    ([red]) => Math.abs(red - background) > CHANNEL_TOLERANCE,
  );
};

const renderPreviews = async (data?: Partial<Db>) => {
  const screen = await render(
    <StoryWrapper data={data}>
      <SettingsPage />
    </StoryWrapper>,
  );
  const changeButtons = screen.getByRole("button", { name: "Change" });
  await expect.poll(() => changeButtons.elements()).toHaveLength(2);
  return changeButtons
    .elements()
    .map((button) => button.querySelector("img") as HTMLImageElement);
};

describe("branding previews", () => {
  beforeEach(async () => {
    await page.viewport(1280, 800);
  });

  it("shows the whole default wordmark in both previews", async () => {
    const previews = await renderPreviews();

    for (const preview of previews) {
      const artwork = await measureArtwork(preview);
      const painted = await measurePainted(preview);
      expect(artwork.width / artwork.height).toBeGreaterThan(2);
      expect(painted.width / painted.height).toBeCloseTo(
        artwork.width / artwork.height,
        0,
      );
    }
  });

  it("still fills both previews with a square logo", async () => {
    const previews = await renderPreviews({
      configuration: [
        {
          id: 1,
          config: {
            ...defaultConfiguration,
            lightModeLogo: SQUARE_LOGO,
            darkModeLogo: SQUARE_LOGO,
          },
        },
      ],
    });

    for (const preview of previews) {
      await expect.poll(() => preview.src).toBe(SQUARE_LOGO);
      expect(await measurePainted(preview)).toEqual({
        width: 100,
        height: 100,
      });
    }
  });
});
