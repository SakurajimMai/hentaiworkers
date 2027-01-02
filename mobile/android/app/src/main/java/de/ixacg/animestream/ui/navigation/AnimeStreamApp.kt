package de.ixacg.animestream.ui.navigation

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.CollectionsBookmark
import androidx.compose.material.icons.filled.Explore
import androidx.compose.material.icons.filled.Home
import androidx.compose.material.icons.filled.MenuBook
import androidx.compose.material.icons.filled.Person
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.NavigationRail
import androidx.compose.material3.NavigationRailItem
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.navigation.NavDestination.Companion.hierarchy
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.NavHostController
import androidx.navigation.NavType
import androidx.navigation.compose.NavHost
import androidx.navigation.compose.composable
import androidx.navigation.compose.currentBackStackEntryAsState
import androidx.navigation.compose.rememberNavController
import androidx.navigation.navArgument
import androidx.navigation.navDeepLink
import de.ixacg.animestream.player.PlayerScreen
import de.ixacg.animestream.reader.ReaderScreen
import de.ixacg.animestream.ui.AnimeStreamViewModel
import de.ixacg.animestream.ui.catalog.DiscoverScreen
import de.ixacg.animestream.ui.catalog.HomeScreen
import de.ixacg.animestream.ui.catalog.MangaCatalogScreen
import de.ixacg.animestream.ui.detail.AnimeDetailScreen
import de.ixacg.animestream.ui.detail.MangaDetailScreen
import de.ixacg.animestream.ui.library.AccountScreen
import de.ixacg.animestream.ui.library.LibraryScreen
import de.ixacg.animestream.ui.library.LoginScreen
import de.ixacg.animestream.ui.library.RegistrationLaunchPolicy
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull

private data class MainDestination(
    val route: String,
    val label: String,
    val icon: ImageVector,
)

private val mainDestinations =
    listOf(
        MainDestination("home", "首页", Icons.Default.Home),
        MainDestination("discover", "发现", Icons.Default.Explore),
        MainDestination("manga", "漫画", Icons.Default.MenuBook),
        MainDestination("library", "书架", Icons.Default.CollectionsBookmark),
        MainDestination("account", "我的", Icons.Default.Person),
    )

@Composable
fun AnimeStreamApp(
    viewModel: AnimeStreamViewModel,
    incomingDeepLinks: Flow<Intent> = emptyFlow(),
) {
    val navController = rememberNavController()
    val backStackEntry by navController.currentBackStackEntryAsState()
    val updateState by viewModel.updateState.collectAsStateWithLifecycle()
    val context = LocalContext.current
    val onRegister: () -> Boolean = {
        RegistrationLaunchPolicy.launch { url -> openExternalUrl(context, url) }
    }
    val route = backStackEntry?.destination?.route
    val showNavigation = isMainDestination(route)
    LaunchedEffect(navController, incomingDeepLinks) {
        incomingDeepLinks.collect { intent -> navController.handleDeepLink(intent) }
    }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        val chrome = navigationChrome(route, maxWidth.value)
        // Keep NavHost in this single Row/Column slot. Exclusive if/else branches would dispose
        // it when chrome hides and drop catalog scroll on back.
        Row(Modifier.fillMaxSize()) {
            if (chrome.showRail) {
                MainNavigationRail(navController)
            }
            Column(Modifier.weight(1f).fillMaxSize()) {
                AppNavHost(
                    navController,
                    viewModel,
                    onRegister,
                    Modifier.weight(1f).fillMaxSize().then(navigationHostInsets(chrome)),
                )
                if (chrome.showBottomBar) {
                    MainNavigationBar(navController)
                }
            }
        }
    }

    if (showNavigation) {
        updateState.available?.let { update ->
            AlertDialog(
                onDismissRequest = viewModel::snoozeUpdate,
                title = { Text("发现新版本") },
                text = {
                    Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        Text("${update.releaseName} 已发布。")
                        Text("将下载适合此设备的 ${update.abi} 安装包，安装时请按系统提示确认。")
                        updateState.message?.let { errorMessage ->
                            Text(
                                text = errorMessage,
                                color = MaterialTheme.colorScheme.error,
                                style = MaterialTheme.typography.bodyMedium,
                            )
                        }
                    }
                },
                confirmButton = {
                    TextButton(
                        onClick = {
                            val opened =
                                openExternalUrl(context, update.apk.url) ||
                                    openExternalUrl(context, update.releasePageUrl)
                            if (opened) {
                                viewModel.snoozeUpdate()
                            } else {
                                viewModel.reportUpdateLaunchFailure()
                            }
                        },
                    ) {
                        Text("立即更新")
                    }
                },
                dismissButton = {
                    TextButton(onClick = viewModel::snoozeUpdate) {
                        Text("稍后提醒")
                    }
                },
            )
        }
    }
}

@Composable
private fun navigationHostInsets(chrome: NavigationChrome): Modifier =
    when {
        chrome.immersive -> Modifier
        chrome.showRail ->
            Modifier.windowInsetsPadding(
                WindowInsets.safeDrawing.only(
                    WindowInsetsSides.Top + WindowInsetsSides.End + WindowInsetsSides.Bottom,
                ),
            )
        chrome.showBottomBar ->
            Modifier.windowInsetsPadding(
                WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal),
            )
        else -> Modifier.windowInsetsPadding(WindowInsets.safeDrawing)
    }

private fun openExternalUrl(
    context: Context,
    url: String,
): Boolean =
    runCatching {
        val targetUrl = url.trim().toHttpUrlOrNull()?.toString() ?: return false
        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(targetUrl)))
        true
    }.getOrDefault(false)

@Composable
private fun MainNavigationBar(
    navController: NavHostController,
    modifier: Modifier = Modifier,
) {
    val current by navController.currentBackStackEntryAsState()
    NavigationBar(modifier = modifier, containerColor = MaterialTheme.colorScheme.surfaceVariant) {
        mainDestinations.forEach { destination ->
            val selected = current?.destination?.hierarchy?.any { it.route == destination.route } == true
            NavigationBarItem(
                selected = selected,
                onClick = { navController.navigateMain(destination.route) },
                icon = { Icon(destination.icon, contentDescription = null) },
                label = { Text(destination.label) },
            )
        }
    }
}

@Composable
private fun MainNavigationRail(navController: NavHostController) {
    val current by navController.currentBackStackEntryAsState()
    NavigationRail(containerColor = MaterialTheme.colorScheme.surfaceVariant) {
        mainDestinations.forEach { destination ->
            val selected = current?.destination?.hierarchy?.any { it.route == destination.route } == true
            NavigationRailItem(
                selected = selected,
                onClick = { navController.navigateMain(destination.route) },
                icon = { Icon(destination.icon, contentDescription = null) },
                label = { Text(destination.label) },
            )
        }
    }
}

@Composable
private fun AppNavHost(
    navController: NavHostController,
    viewModel: AnimeStreamViewModel,
    onRegister: () -> Boolean,
    modifier: Modifier,
) {
    fun animeDetail(id: Long) = navController.navigate("anime/$id")

    fun mangaDetail(id: Long) = navController.navigate("manga-detail/$id")

    fun reader(
        mangaId: Long,
        chapter: Double,
        page: Int = 0,
    ) {
        val boundedPage = page.coerceAtLeast(0)
        viewModel.prepareReader(mangaId, chapter, boundedPage)
        navController.navigate("reader/$mangaId/${chapter.toRouteNumber()}?page=$boundedPage")
    }

    NavHost(navController = navController, startDestination = "home", modifier = modifier) {
        composable("home") {
            HomeScreen(
                viewModel = viewModel,
                onAnime = ::animeDetail,
                onManga = ::mangaDetail,
                onAllManga = { navController.navigateMain("manga") },
            )
        }
        composable("discover") {
            DiscoverScreen(viewModel = viewModel, onAnime = ::animeDetail)
        }
        composable("manga") {
            MangaCatalogScreen(viewModel = viewModel, onManga = ::mangaDetail)
        }
        composable("library") {
            LibraryScreen(
                viewModel = viewModel,
                onAnime = ::animeDetail,
                onManga = ::mangaDetail,
                onReader = ::reader,
            )
        }
        composable("account") {
            AccountScreen(
                viewModel = viewModel,
                onLogin = { navController.navigate("login") },
                onRegister = onRegister,
            )
        }
        composable("login") {
            LoginScreen(
                viewModel = viewModel,
                onBack = navController::navigateUp,
                onSuccess = { navController.popBackStack() },
                onRegister = onRegister,
            )
        }
        composable(
            route = "anime/{animeId}",
            arguments = listOf(navArgument("animeId") { type = NavType.LongType }),
            deepLinks =
                listOf(
                    navDeepLink { uriPattern = "animestream://anime/{animeId}" },
                    navDeepLink { uriPattern = "animestream://detail/{animeId}" },
                ),
        ) { entry ->
            val id = entry.arguments?.getLong("animeId") ?: return@composable
            AnimeDetailScreen(
                animeId = id,
                viewModel = viewModel,
                onBack = navController::navigateUp,
                onPlay = { navController.navigate("player/$it") },
                onAnime = ::animeDetail,
                onTag = { tag ->
                    viewModel.setAnimeTag(tag)
                    navController.navigateMain("discover")
                },
            )
        }
        composable(
            route = MANGA_DETAIL_ROUTE,
            arguments = listOf(navArgument("mangaId") { type = NavType.LongType }),
            deepLinks =
                listOf(
                    navDeepLink { uriPattern = "animestream://manga/{mangaId}" },
                    navDeepLink { uriPattern = "animestream://manga-detail/{mangaId}" },
                ),
        ) { entry ->
            val id = entry.arguments?.getLong("mangaId") ?: return@composable
            MangaDetailScreen(
                mangaId = id,
                viewModel = viewModel,
                onBack = navController::navigateUp,
                onRead = { mangaId, chapter -> reader(mangaId, chapter) },
                onManga = ::mangaDetail,
                onTag = { tag ->
                    viewModel.setMangaTag(tag)
                    navController.navigateMain("manga")
                },
            )
        }
        composable(
            route = "player/{animeId}",
            arguments = listOf(navArgument("animeId") { type = NavType.LongType }),
            deepLinks = listOf(navDeepLink { uriPattern = "animestream://player/{animeId}" }),
        ) { entry ->
            val id = entry.arguments?.getLong("animeId") ?: return@composable
            PlayerScreen(id, viewModel, navController::navigateUp)
        }
        composable(
            route = "reader/{mangaId}/{chapter}?page={page}",
            arguments =
                listOf(
                    navArgument("mangaId") { type = NavType.LongType },
                    navArgument("chapter") { type = NavType.StringType },
                    navArgument("page") {
                        type = NavType.IntType
                        defaultValue = 0
                    },
                ),
            deepLinks =
                listOf(
                    navDeepLink { uriPattern = "animestream://reader/{mangaId}/{chapter}" },
                    navDeepLink { uriPattern = "animestream://reader/{mangaId}/{chapter}?page={page}" },
                    navDeepLink { uriPattern = "animestream://manga-reader/{mangaId}/{chapter}" },
                    navDeepLink { uriPattern = "animestream://manga-reader/{mangaId}/{chapter}?page={page}" },
                ),
        ) { entry ->
            val id = entry.arguments?.getLong("mangaId") ?: return@composable
            val chapter = entry.arguments?.getString("chapter")?.toDoubleOrNull() ?: return@composable
            val page = entry.arguments?.getInt("page") ?: 0
            ReaderScreen(
                mangaId = id,
                chapterNumber = chapter,
                initialPage = page,
                readerRequestId = entry.id,
                viewModel = viewModel,
                onBack = navController::navigateUp,
                onChapter = { next ->
                    viewModel.prepareReader(id, next, 0)
                    navController.navigate("reader/$id/${next.toRouteNumber()}?page=0") {
                        popUpTo(entry.destination.id) { inclusive = true }
                    }
                },
                onMangaDetail = {
                    if (navController.currentBackStackEntry?.id == entry.id) {
                        val previousEntry = navController.previousBackStackEntry
                        val previousMangaId =
                            previousEntry?.arguments
                                ?.takeIf { it.containsKey("mangaId") }
                                ?.getLong("mangaId")
                        if (
                            shouldPopToPreviousMangaDetail(
                                previousRoute = previousEntry?.destination?.route,
                                previousMangaId = previousMangaId,
                                targetMangaId = id,
                            )
                        ) {
                            navController.popBackStack()
                        } else {
                            navController.navigate("manga-detail/$id") {
                                launchSingleTop = true
                            }
                        }
                    }
                },
            )
        }
    }
}

private fun NavHostController.navigateMain(route: String) {
    navigate(route) {
        popUpTo(graph.findStartDestination().id) { saveState = true }
        launchSingleTop = true
        restoreState = true
    }
}

private fun Double.toRouteNumber(): String = if (this % 1.0 == 0.0) toLong().toString() else toString()
