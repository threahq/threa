import type { EvalCase } from "../../framework/types"

export interface MultimodalVisionInput {
  message: string
  imageBase64: string
  imageMimeType: string
  imageFilename: string
  imageDescription: string
}

export interface MultimodalVisionExpected {
  shouldMention: string[]
  shouldNotMention?: string[]
  reason: string
}

function createCase(
  id: string,
  name: string,
  input: MultimodalVisionInput,
  expectedOutput: MultimodalVisionExpected
): EvalCase<MultimodalVisionInput, MultimodalVisionExpected> {
  return {
    id: `vision-${id}`,
    name,
    input,
    expectedOutput,
  }
}

const RED_SQUARE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR42mO4IyJCU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAJ3LED19/LmKAAAAAElFTkSuQmCC"

const BLUE_SQUARE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR42mMQ0bhDU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULAHncYD2v4JFYAAAAAElFTkSuQmCC"

const GREEN_SQUARE_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAAKklEQVR42mMQ2aJBU8QwasGoBaMWjFowasGoBaMWjFowasGoBaMWDBULABEzwC77j6hfAAAAAElFTkSuQmCC"

const GRADIENT_PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAEAAAAAgCAIAAAAt/+nTAAAA/klEQVR42u3PkaKDABQA0GAQBEEQBEGQBEEwCIJBEARBEARBEAyCQTIIgsEgCIIgCIIgCIIgCIIkCIIgGARBEPS+4fk9f3AQBEFutxuKohiG4ThOEARJkhRF0TTNMAzLshzH8TwvCML9fhdFUZKkx+Mhy7KiKKqqapqm67phGKZpWpZl27bjOM/n03Xd1+vled77/fZ9PwiCz+fz/X7DMIyiKI7jJEnSNM2yLM/zoijKsqyqqq7rpmnatu26ru/7YRjGcZymaZ7nZVnWdf39ftu27ft+HMd5ntd1IRCAAAQgAAEIQAACEIAABCAAAQhAAAIQgAAEIAABCEDgv4E//K70pkhDr4wAAAAASUVORK5CYII="

export const multimodalVisionCases: EvalCase<MultimodalVisionInput, MultimodalVisionExpected>[] = [
  createCase(
    "red-square-001",
    "Vision: Should identify a red colored image",
    {
      message: "What color is in this image?",
      imageBase64: RED_SQUARE_PNG,
      imageMimeType: "image/png",
      imageFilename: "red-square.png",
      imageDescription: "A solid red square",
    },
    {
      shouldMention: ["red"],
      shouldNotMention: ["blue", "green", "yellow", "purple"],
      reason: "The image is a solid red square - the agent should identify the color as red",
    }
  ),

  createCase(
    "blue-square-001",
    "Vision: Should identify a blue colored image",
    {
      message: "Describe what you see in this image.",
      imageBase64: BLUE_SQUARE_PNG,
      imageMimeType: "image/png",
      imageFilename: "blue-square.png",
      imageDescription: "A solid blue square",
    },
    {
      shouldMention: ["blue"],
      shouldNotMention: ["red", "green", "yellow"],
      reason: "The image is a solid blue square - the agent should identify the color",
    }
  ),

  createCase(
    "describe-image-001",
    "Vision: Should describe the image when asked",
    {
      message: "Can you tell me what's in this attached image?",
      imageBase64: GREEN_SQUARE_PNG,
      imageMimeType: "image/png",
      imageFilename: "green-square.png",
      imageDescription: "A solid green square",
    },
    {
      shouldMention: ["green", "square"],
      reason: "The agent should describe both the color and shape when asked about the image",
    }
  ),

  createCase(
    "gradient-001",
    "Vision: Should describe a gradient image",
    {
      message: "What do you see in this image?",
      imageBase64: GRADIENT_PNG,
      imageMimeType: "image/png",
      imageFilename: "gradient.png",
      imageDescription: "A gradient from dark to light",
    },
    {
      shouldMention: ["gradient"],
      reason: "The agent should recognize this as a gradient pattern",
    }
  ),

  createCase(
    "specific-question-001",
    "Vision: Should answer specific questions about image content",
    {
      message: "Is this image mostly dark or mostly light?",
      imageBase64: RED_SQUARE_PNG,
      imageMimeType: "image/png",
      imageFilename: "color-test.png",
      imageDescription: "A solid red square (medium brightness)",
    },
    {
      shouldMention: [],
      reason: "The agent should engage with the question about brightness, demonstrating it can see the image",
    }
  ),

  createCase(
    "image-acknowledgment-001",
    "Vision: Should acknowledge receiving an image",
    {
      message: "I'm sharing this image with you",
      imageBase64: BLUE_SQUARE_PNG,
      imageMimeType: "image/png",
      imageFilename: "shared-image.png",
      imageDescription: "A solid blue square",
    },
    {
      shouldMention: ["image", "see"],
      reason: "When a user shares an image, the agent should acknowledge it and describe what it sees",
    }
  ),
]
