import {execFileSync} from "node:child_process";
import {readFileSync, statSync} from "node:fs";
import {join} from "node:path";

function ffmpeg(...args: string[]) {
  execFileSync("ffmpeg", ["-nostdin", "-v", "error", ...args], {stdio: "inherit"});
}

export function compose(clips: string[], layout: string, directory: string) {
  const video = join(directory, "clip.mp4");
  const marks = clips.map((clip) => Number(readFileSync(`${clip}.ms`, "utf8")));
  const filters = clips.map((_, i) => {
    const chain = ["fps=30", "setpts=PTS-STARTPTS"];
    if (layout === "split") {
      // Hold the earlier side's first frame. Never cut frames or retime either interaction.
      const frames = Math.round(((Math.max(...marks) - marks[i]!) * 30) / 1000);
      chain.push(`tpad=start_mode=clone:start=${frames}`);
    }
    if (layout !== "single") {
      const font = process.platform === "darwin" ? "fontfile=/System/Library/Fonts/Supplemental/Arial Bold.ttf" : "font=Sans";
      chain.push("pad=iw+24:ih+64:12:52:color=0x202022", `drawtext=${font}:text=${i ? "After" : "Before"}:fontsize=21:fontcolor=white:x=28:y=17`);
    }
    return `[${i}:v]${chain.join(",")}[v${i}]`;
  });
  if (layout !== "single") filters.push(`[v0][v1]${layout === "split" ? "hstack" : "concat=n=2:v=1:a=0"}[out]`);
  const inputs = clips.flatMap((clip) => ["-i", `${clip}.webm`]);
  const graph = ["-filter_complex", filters.join(";"), "-map", layout === "single" ? "[v0]" : "[out]"];
  ffmpeg(...inputs, ...graph, "-an", "-c:v", "libx264", "-crf", "20", "-pix_fmt", "yuv420p", "-movflags", "+faststart", video);
  const seconds = Number(execFileSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", video], {encoding: "utf8"}));
  const bytes = statSync(video).size;
  console.log(`${seconds.toFixed(2)} s, ${bytes} bytes`);
  if (!(seconds > 0 && seconds <= 12) || bytes > 1_500_000) throw new Error("Keep the clip within 12 seconds and 1.5 MB. Record fewer steps.");
  const poster = (layout === "split" ? Math.max(...marks) : marks[0]!) / 1000 + 0.4;
  ffmpeg("-ss", String(poster), "-i", video, "-frames:v", "1", join(directory, "poster.png"));
}
