import { BrowserRouter, Routes, Route } from 'react-router-dom'
import Layout from '~/components/Layout'
import Home from '~/pages/Home'
import Features from '~/pages/Features'
import Docs from '~/pages/Docs'
import Changelog from '~/pages/Changelog'
import Roadmap from '~/pages/Roadmap'
import Development from '~/pages/Development'
import Acknowledgments from '~/pages/Acknowledgments'
import { productionBase } from '~/lib/siteBase'

export default function App() {
	return (
		<BrowserRouter basename={productionBase.replace(/\/$/, '')}>
			<Routes>
				<Route element={<Layout />}>
					<Route index element={<Home />} />
					<Route path="features" element={<Features />} />
					<Route path="roadmap" element={<Roadmap />} />
					<Route path="docs" element={<Docs />} />
					<Route path="development" element={<Development />} />
					<Route path="changelog" element={<Changelog />} />
					<Route path="changelog/:version" element={<Changelog />} />
					{/* Not a header section: the footer credit and the README credit open it. */}
					<Route path="acknowledgments" element={<Acknowledgments />} />
				</Route>
			</Routes>
		</BrowserRouter>
	)
}
