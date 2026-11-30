// three's loaders/exporters assume a browser; these are the few bits they touch in Node.
globalThis.self ??= globalThis;
globalThis.window ??= globalThis;

if (!globalThis.FileReader)
{
	globalThis.FileReader = class
	{
		readAsArrayBuffer(blob)
		{
			blob.arrayBuffer().then((buffer) => { this.result = buffer; this.onloadend?.(); this.onload?.({ target: this }); });
		}

		readAsDataURL(blob)
		{
			blob.arrayBuffer().then((buffer) =>
			{
				this.result = `data:${blob.type};base64,${Buffer.from(buffer).toString("base64")}`;
				this.onloadend?.();
				this.onload?.({ target: this });
			});
		}
	};
}
