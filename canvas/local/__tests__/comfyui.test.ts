import { describe, expect, it } from "bun:test";
import { ComfyClient, ComfyProgressTracker, inspectPromptInputs } from "../comfy-client";
import { parseConnectionTarget } from "../comfy-connection";
import {
  convertUiWorkflowToPrompt,
  inspectWorkflowHealth,
  matchRatioOption,
  pickComfyOutputItem,
  pruneEmptyLoadImages,
  pruneNodesAndLinks,
  resolveRefImageSlots,
  scanWorkflowBindings,
} from "../comfyui";

describe("canvas local comfyui", () => {
  it("converts UI canvas JSON (including subgraph & bypass) to API prompt and auto-maps @tags", () => {
    const uiWorkflow = {
      nodes: [
        {
          id: 1,
          type: "CLIPTextEncode",
          title: "Positive @prompt",
          inputs: [{ name: "clip", type: "CLIP", link: null }],
          widgets_values: ["a cinematic shot"],
        },
        {
          id: 2,
          type: "Reroute",
          mode: 4, // bypassed
          inputs: [{ name: "", type: "CONDITIONING", link: 10 }],
          outputs: [{ name: "", type: "CONDITIONING" }],
        },
        {
          id: 3,
          type: "KSampler",
          inputs: [
            { name: "positive", type: "CONDITIONING", link: 11 },
            { name: "negative", type: "CONDITIONING", link: null },
            { name: "latent_image", type: "LATENT", link: 12 },
          ],
          widgets_values: [42, "randomize", 20, 7.5, "euler", "normal", 1],
        },
        {
          id: 4,
          type: "EmptyLatentImage",
          inputs: [],
          widgets_values: [1024, 576, 1],
        },
      ],
      links: [
        [10, 1, 0, 2, 0, "CONDITIONING"],
        [11, 2, 0, 3, 0, "CONDITIONING"],
        [12, 4, 0, 3, 2, "LATENT"],
      ],
    };

    const objectInfo = {
      CLIPTextEncode: {
        input: { required: { text: ["STRING"] } },
        input_order: { required: ["text"] },
      },
      KSampler: {
        input: {
          required: {
            seed: ["INT"],
            steps: ["INT"],
            cfg: ["FLOAT"],
            sampler_name: ["COMBO"],
            scheduler: ["COMBO"],
            denoise: ["FLOAT"],
          },
        },
        input_order: {
          required: ["seed", "steps", "cfg", "sampler_name", "scheduler", "denoise"],
        },
      },
      EmptyLatentImage: {
        input: { required: { width: ["INT"], height: ["INT"], batch_size: ["INT"] } },
        input_order: { required: ["width", "height", "batch_size"] },
      },
    };

    const apiPrompt = convertUiWorkflowToPrompt(uiWorkflow, objectInfo);
    expect(apiPrompt["2"]).toBeUndefined(); // bypassed reroute removed
    expect(apiPrompt["3"].inputs.positive).toEqual(["1", 0]); // bypass passthrough to node 1
    expect(apiPrompt["3"].inputs.seed).toBe(42);
    expect(apiPrompt["3"].inputs.steps).toBe(20); // control_after_generate "randomize" skipped

    const bindings = scanWorkflowBindings(apiPrompt, "t2i");
    expect(bindings.prompt).toEqual({ nodeId: "1", input: "text", mode: "title", transform: undefined });
    expect(bindings.seed?.nodeId).toBe("3");
    expect(bindings.width).toEqual({ nodeId: "4", input: "width", mode: "fallback" });

    const health = inspectWorkflowHealth({
      apiPrompt,
      rawWorkflow: uiWorkflow,
      capability: "t2i",
      bindings,
      objectInfo,
    });
    expect(health.status).toBe("ready");
    expect(health.issues).toEqual([]);
  });

  it("reports not_ready when required slots for i2v are missing", () => {
    const apiPrompt = {
      "1": { class_type: "CLIPTextEncode", inputs: { text: "hello" } },
    };
    const bindings = scanWorkflowBindings(apiPrompt, "i2v");
    const health = inspectWorkflowHealth({
      apiPrompt,
      rawWorkflow: apiPrompt,
      capability: "i2v",
      bindings,
    });
    expect(health.status).toBe("not_ready");
    expect(health.issues.some((i) => i.includes("first_frame"))).toBe(true);
  });

  it("remaps bypassed nodes, subgraphs (outputNode -20), and widgets_values_named regardless of node order", () => {
    const uiWorkflow = {
      definitions: {
        subgraphs: [
          {
            id: "sg-1",
            inputNode: { id: -10 },
            outputNode: { id: -20 },
            nodes: [
              {
                id: 57,
                type: "VAEDecode",
                inputs: [
                  { name: "samples", type: "LATENT", link: 1 },
                  { name: "vae", type: "VAE", link: null },
                ],
                outputs: [{ name: "IMAGE", type: "IMAGE" }],
              },
            ],
            links: [
              [1, -10, 0, 57, 0, "LATENT"],
              [2, 57, 0, -20, 0, "IMAGE"],
            ],
          },
        ],
      },
      nodes: [
        // Consumer SaveImage appears BEFORE subgraph 459 and bypassed node 11
        {
          id: 9,
          type: "SaveImage",
          inputs: [{ name: "images", type: "IMAGE", link: 30 }],
          widgets_values_named: { filename_prefix: "ComfyUI" },
        },
        {
          id: 3,
          type: "KSampler",
          inputs: [{ name: "model", type: "MODEL", link: 20 }],
          widgets_values: [47447417949230, "randomize", 9, 1, "euler", "simple", 1],
          widgets_values_named: {
            cfg: 1,
            control_after_generate: "randomize",
            denoise: 1,
            sampler_name: "euler",
            scheduler: "simple",
            seed: 47447417949230,
            steps: 9,
          },
        },
        {
          id: 11,
          type: "ModelSamplingAuraFlow",
          mode: 4, // bypassed AFTER consumer KSampler #3
          inputs: [{ name: "model", type: "MODEL", link: 10 }],
          outputs: [{ name: "MODEL", type: "MODEL" }],
        },
        {
          id: 16,
          type: "UNETLoader",
          inputs: [],
          widgets_values_named: { unet_name: "z_image_turbo.safetensors", weight_dtype: "default" },
        },
        {
          id: 459,
          type: "sg-1",
          inputs: [{ name: "samples", type: "LATENT", link: 25 }],
          outputs: [{ name: "IMAGE", type: "IMAGE" }],
        },
      ],
      links: [
        [10, 16, 0, 11, 0, "MODEL"],
        [20, 11, 0, 3, 0, "MODEL"],
        [25, 3, 0, 459, 0, "LATENT"],
        [30, 459, 0, 9, 0, "IMAGE"],
      ],
    };

    const apiPrompt = convertUiWorkflowToPrompt(uiWorkflow);
    expect(apiPrompt["11"]).toBeUndefined();
    expect(apiPrompt["3"].inputs.model).toEqual(["16", 0]);
    expect(apiPrompt["3"].inputs.seed).toBe(47447417949230);
    expect(apiPrompt["3"].inputs.steps).toBe(9);
    expect(apiPrompt["3"].inputs.cfg).toBe(1);
    expect(apiPrompt["3"].inputs.sampler_name).toBe("euler");
    expect(apiPrompt["3"].inputs.scheduler).toBe("simple");
    expect(apiPrompt["9"].inputs.images).toEqual(["459:57", 0]);
  });

  it("prunes links to muted (mode 2) or unlinked-source bypassed (mode 4) nodes", () => {
    const uiWorkflow = {
      nodes: [
        {
          id: 89,
          type: "LoadAudio",
          mode: 4, // bypassed source node with no upstream audio input
          inputs: [{ name: "audio", type: "COMBO", link: null, widget: { name: "audio" } }],
          outputs: [{ name: "AUDIO", type: "AUDIO" }],
          widgets_values: ["demo.mp3"],
        },
        {
          id: 75,
          type: "MiniMaxH3ReferenceToVideo",
          inputs: [
            { name: "prompt", type: "STRING", link: null, widget: { name: "prompt" } },
            { name: "ref_audios.ref_audio_0", type: "AUDIO", link: 135 },
          ],
          widgets_values: ["a video shot"],
        },
      ],
      links: [[135, 89, 0, 75, 1, "AUDIO"]],
    };
    const apiPrompt = convertUiWorkflowToPrompt(uiWorkflow);
    expect(apiPrompt["89"]).toBeUndefined();
    expect(apiPrompt["75"].inputs.prompt).toBe("a video shot");
    expect("ref_audios.ref_audio_0" in apiPrompt["75"].inputs).toBe(false);
  });

  it("matches ComfyUI V3 COMBO ratio options like ResolutionSelector", () => {
    const v3Spec = [
      "COMBO",
      {
        default: "1:1 (Square)",
        options: ["1:1 (Square)", "3:4 (Portrait Standard)", "16:9 (Widescreen)"],
      },
    ];
    expect(matchRatioOption("16:9", v3Spec)).toBe("16:9 (Widescreen)");
    expect(matchRatioOption("3:4", [["1:1 (Square)", "3:4 (Portrait Standard)"]])).toBe("3:4 (Portrait Standard)");
  });

  it("detects dangling upstream links in inspectWorkflowHealth", () => {
    const brokenPrompt = {
      "3": {
        class_type: "KSampler",
        inputs: { model: ["11", 0], seed: 1, steps: 9 },
      },
      "6": {
        class_type: "CLIPTextEncode",
        inputs: { text: "hello" },
      },
    };
    const bindings = scanWorkflowBindings(brokenPrompt, "t2i");
    const health = inspectWorkflowHealth({
      apiPrompt: brokenPrompt,
      rawWorkflow: brokenPrompt,
      capability: "t2i",
      bindings,
    });
    expect(health.status).toBe("not_ready");
    expect(health.issues.some((i) => i.includes("#11"))).toBe(true);
  });

  it("prioritizes video outputs over preview images in pickComfyOutputItem", () => {
    const outputs = {
      "12": { images: [{ filename: "preview_0001.png", subfolder: "", type: "temp" }] },
      "25": { gifs: [{ filename: "wan_out_0001.mp4", subfolder: "", type: "output" }] },
    };
    expect(pickComfyOutputItem(outputs, "i2v").item?.filename).toBe("wan_out_0001.mp4");

    const saveVideoInImages = {
      "8": { images: [{ filename: "ComfyUI_0001.png", subfolder: "", type: "temp" }] },
      "19": { images: [{ filename: "ComfyUI_video_0001.mp4", subfolder: "", type: "output" }] },
    };
    expect(pickComfyOutputItem(saveVideoInImages, "fl2v").item?.filename).toBe("ComfyUI_video_0001.mp4");

    const imageOnly = {
      "9": { images: [{ filename: "ComfyUI_0001.png", subfolder: "", type: "output" }] },
    };
    const res = pickComfyOutputItem(imageOnly, "i2v");
    expect(res.item).toBeNull();
    expect(res.firstImageFilename).toBe("ComfyUI_0001.png");

    expect(pickComfyOutputItem(outputs, "t2i").item?.filename).toBe("preview_0001.png");
  });

  it("prunes empty LoadImage nodes and detaches downstream links", () => {
    const wf: Record<string, any> = {
      "39": { class_type: "LoadImage", inputs: { image: "hero.png" } },
      "63": { class_type: "LoadImage", inputs: { image: "" } },
      "75": {
        class_type: "MiniMaxH3ReferenceToVideo",
        inputs: {
          "ref_images.ref_image_0": ["39", 0],
          "ref_images.ref_image_3": ["63", 0],
        },
      },
    };
    pruneEmptyLoadImages(wf);
    expect(wf["39"]).toBeDefined();
    expect(wf["63"]).toBeUndefined();
    expect(wf["75"].inputs["ref_images.ref_image_0"]).toEqual(["39", 0]);
    expect(wf["75"].inputs["ref_images.ref_image_3"]).toBeUndefined();
  });

  it("supports up to 9 refImages slots and auto-bypasses unused LoadImage nodes", () => {
    const wf: Record<string, any> = {};
    const refInputs: Record<string, any> = {};
    for (let i = 1; i <= 9; i++) {
      const id = String(10 + i);
      wf[id] = { class_type: "LoadImage", inputs: { image: i <= 3 ? `stale_${i}.png` : "" } };
      refInputs[`ref_images.ref_image_${i - 1}`] = [id, 0];
    }
    wf["99"] = { class_type: "MiniMaxH3ReferenceToVideo", inputs: refInputs };

    const bindings = scanWorkflowBindings(wf, "i2v");
    expect(bindings.refImages).toHaveLength(9);

    const slots = resolveRefImageSlots(wf, bindings, "i2v");
    expect(slots).toHaveLength(9);
    // Simulate 2 uploaded images: slots 0..1 filled, slots 2..8 bypassed/pruned
    const unused = slots.slice(2).map((s) => s.nodeId);
    pruneNodesAndLinks(wf, unused);
    expect(wf["11"]).toBeDefined();
    expect(wf["12"]).toBeDefined();
    expect(wf["13"]).toBeUndefined();
    expect(wf["19"]).toBeUndefined();
    expect(wf["99"].inputs["ref_images.ref_image_0"]).toEqual(["11", 0]);
    expect(wf["99"].inputs["ref_images.ref_image_1"]).toEqual(["12", 0]);
    expect(wf["99"].inputs["ref_images.ref_image_2"]).toBeUndefined();
    expect(wf["99"].inputs["ref_images.ref_image_8"]).toBeUndefined();
  });

  it("tracks WebSocket progress including buffered out-of-order messages", () => {
    const tracker = new ComfyProgressTracker("http://127.0.0.1:8188", false);
    tracker.connect("cid-1", {
      "3": { class_type: "KSampler", inputs: {}, _meta: { title: "主采样器" } },
    });
    // Out-of-order execution_start before register()
    tracker.ingest("cid-1", { type: "execution_start", data: { prompt_id: "pid-1" } });
    tracker.register("pid-1", "cid-1", 7);
    expect(tracker.get("pid-1")?.phase).toBe("running");

    tracker.ingest("cid-1", { type: "executing", data: { prompt_id: "pid-1", node: "3" } });
    expect(tracker.get("pid-1")?.label).toBe("正在执行：主采样器");

    tracker.ingest("cid-1", { type: "progress", data: { prompt_id: "pid-1", node: "3", value: 10, max: 20 } });
    expect(tracker.get("pid-1")?.percent).toBe(50);
    expect(tracker.get("pid-1")?.detail).toBe("真实步进 10 / 20");

    tracker.ingest("cid-1", { type: "status", data: { status: { exec_info: { queue_remaining: 2 } } } });
    expect(tracker.get("pid-1")?.queueRemaining).toBe(2);

    tracker.ingest("cid-1", { type: "execution_success", data: { prompt_id: "pid-1" } });
    expect(tracker.get("pid-1")?.phase).toBe("collecting");
    expect(tracker.get("pid-1")?.percent).toBe(100);
  });

  it("preflights prompt inputs including missing node, required field, and Autogrow V3", () => {
    const issues = inspectPromptInputs(
      {
        "1": { class_type: "UnknownNode", inputs: {} },
        "2": { class_type: "KSampler", inputs: { model: ["999", 0] } },
      },
      {
        KSampler: {
          input: {
            required: {
              seed: ["INT"],
              refs: ["COMFY_AUTOGROW_V3", { template: { min: 1, prefix: "ref_", max: 3, input: { required: { image: ["IMAGE"] } } } }],
            },
          },
        },
      },
    );
    expect(issues.some((i) => i.kind === "missing_node" && i.detail === "UnknownNode")).toBe(true);
    expect(issues.some((i) => i.kind === "missing_input" && i.detail === "seed")).toBe(true);
    expect(issues.some((i) => i.kind === "missing_input" && i.detail === "refs.ref_0")).toBe(true);
    expect(issues.some((i) => i.kind === "missing_origin" && i.detail === "999")).toBe(true);
  });

  it("validates connection targets securely (loopback HTTP, HTTPS, and SSH)", () => {
    expect(parseConnectionTarget({ kind: "url", url: "http://127.0.0.1:8188/" })).toEqual({
      kind: "url",
      name: "本机 ComfyUI",
      url: "http://127.0.0.1:8188",
    });
    expect(parseConnectionTarget({ kind: "url", name: "Cloud", url: "https://comfy.example.com/" })).toEqual({
      kind: "url",
      name: "Cloud",
      url: "https://comfy.example.com",
    });
    expect(() => parseConnectionTarget({ kind: "url", url: "http://192.168.1.50:8188" })).toThrow();
    expect(() => parseConnectionTarget({ kind: "ssh", host: "-oProxyCommand=bad", port: 8188 })).toThrow();
    expect(
      parseConnectionTarget({ kind: "ssh", name: "4090服务器", host: "gpu@10.0.0.5", port: 8188, service: "comfyui.service" }),
    ).toEqual({
      kind: "ssh",
      name: "4090服务器",
      host: "gpu@10.0.0.5",
      port: 8188,
      service: "comfyui.service",
    });
  });

  it("performs confirmed cancellation via /interrupt + /queue delete fallback on 404", async () => {
    const calls: string[] = [];
    let queueCheck = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      if (url.endsWith("/api/jobs/p-123/cancel")) return new Response("not found", { status: 404 });
      if (url.endsWith("/queue")) {
        queueCheck++;
        if (queueCheck === 1) {
          return Response.json({ queue_running: [[0, "p-123"]], queue_pending: [] });
        }
        return Response.json({ queue_running: [], queue_pending: [] });
      }
      if (url.endsWith("/interrupt")) return Response.json({ ok: true });
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch;
    try {
      const client = new ComfyClient("http://127.0.0.1:8188", { liveProgress: false, cancelConfirmationTimeoutMs: 1000 });
      const ok = await client.cancel("p-123");
      expect(ok).toBe(true);
      expect(calls.some((c) => c.endsWith("/interrupt"))).toBe(true);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
