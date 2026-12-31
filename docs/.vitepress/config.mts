import { defineConfig } from "vitepress";

const repo = "https://github.com/hakkelt/kvader";

export default defineConfig({
	title: "kvader",
	description: "Embeddable viewer for N-dimensional medical image volumes",
	base: "/kvader/",
	cleanUrls: true,
	// Built separately and copied next to the site.
	ignoreDeadLinks: [/^\/playground\//],
	themeConfig: {
		search: { provider: "local" },
		socialLinks: [{ icon: "github", link: repo }],
		editLink: { pattern: `${repo}/edit/main/docs/:path` },
		nav: [
			{ text: "Guide", link: "/web" },
			{ text: "Examples", link: "/playground/", target: "_blank" },
			{ text: "Changelog", link: `${repo}/blob/main/CHANGELOG.md` },
		],
		sidebar: [
			{
				text: "Use",
				items: [
					{ text: "In a web page", link: "/web" },
					{ text: "In a Python notebook", link: "/python" },
					{ text: "In a Julia notebook", link: "/julia" },
					{ text: "From a server", link: "/server" },
				],
			},
			{
				text: "Background",
				items: [
					{ text: "Design", link: "/design" },
					{ text: "Architecture", link: "/architecture" },
				],
			},
		],
	},
});
