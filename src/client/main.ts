const params = new URLSearchParams(location.search);

if (params.has("gallery"))
	import("./gallery").then((m) => m.startGallery());
else
	import("./range").then((m) => m.startRange());
