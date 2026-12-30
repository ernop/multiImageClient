package com.fuseki.miic

import android.app.Application
import coil3.ImageLoader
import coil3.PlatformContext
import coil3.SingletonImageLoader
import coil3.disk.DiskCache
import coil3.memory.MemoryCache
import coil3.network.okhttp.OkHttpNetworkFetcherFactory
import com.fuseki.miic.data.AppPrefs
import com.fuseki.miic.data.MiicApiClient
import com.fuseki.miic.data.PersistentCookieJar
import okhttp3.OkHttpClient
import okio.Path.Companion.toOkioPath
import java.io.File
import java.util.concurrent.TimeUnit

class MiicApplication : Application(), SingletonImageLoader.Factory {
    lateinit var cookieJar: PersistentCookieJar
        private set
    lateinit var prefs: AppPrefs
        private set
    lateinit var okHttpClient: OkHttpClient
        private set
    lateinit var apiClient: MiicApiClient
        private set

    override fun onCreate() {
        super.onCreate()
        cookieJar = PersistentCookieJar(this)
        prefs = AppPrefs(this)
        okHttpClient = OkHttpClient.Builder()
            .cookieJar(cookieJar)
            .connectTimeout(20, TimeUnit.SECONDS)
            .readTimeout(90, TimeUnit.SECONDS)
            .writeTimeout(90, TimeUnit.SECONDS)
            .followRedirects(true)
            .followSslRedirects(true)
            .build()
        apiClient = MiicApiClient(okHttpClient) { cookieJar.clearAll() }
    }

    override fun newImageLoader(context: PlatformContext): ImageLoader {
        return ImageLoader.Builder(context)
            .components {
                add(OkHttpNetworkFetcherFactory(callFactory = { okHttpClient }))
            }
            .memoryCache {
                MemoryCache.Builder()
                    .maxSizePercent(context, 0.25)
                    .build()
            }
            .diskCache {
                DiskCache.Builder()
                    .directory(File(cacheDir, "image_cache").toOkioPath())
                    .maxSizeBytes(256L * 1024L * 1024L)
                    .build()
            }
            .build()
    }
}
