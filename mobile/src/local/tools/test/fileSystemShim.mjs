// Pretends every model file is downloaded (and not mid-download).
export class File {
  constructor(...parts) {
    this.name = String(parts[parts.length - 1]?.uri ?? parts[parts.length - 1]);
    this.uri = "file:///models/" + this.name;
    this.exists = !this.name.endsWith(".resume.json");
    this.size = this.name.includes("embeddinggemma") ? 333590944 : this.name.includes("LFM3") ? 1049615680 : 1;
  }
  delete() {}
  textSync() {
    return "";
  }
}
export class Directory {
  constructor() {
    this.exists = true;
    this.uri = "file:///models";
  }
  create() {}
}
export const Paths = { document: "doc" };
export const FileMode = {};
export class DownloadTask {}
