const params = new URLSearchParams(location.search);

if (params.has("gallery"))
	import("./gallery").then((m) => m.startGallery());
else
	import("./game").then((m) => m.startGame());
