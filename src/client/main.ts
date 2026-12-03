const params = new URLSearchParams(location.search);

if (params.has("gallery"))
	import("./gallery").then((m) => m.startGallery());
else if (params.has("hostcheck"))
	import("./hostcheck").then((m) => m.startHostCheck());
else
	import("./game").then((m) => m.startGame());
