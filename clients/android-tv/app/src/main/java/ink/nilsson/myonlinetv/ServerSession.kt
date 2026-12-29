package ink.nilsson.myonlinetv

import okhttp3.Cookie
import okhttp3.CookieJar
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import java.util.concurrent.TimeUnit

/** In-memory, origin-scoped cookies shared by every Activity and the media client. */
class MemoryCookieJar:CookieJar {
    private val cookies=mutableMapOf<String,MutableList<Cookie>>()
    private fun origin(url:HttpUrl)="${url.scheme}://${url.host}:${url.port}"
    @Synchronized override fun saveFromResponse(url:HttpUrl,incoming:List<Cookie>) {
        val stored=cookies.getOrPut(origin(url)){mutableListOf()}
        for(cookie in incoming) {
            stored.removeAll { it.name==cookie.name && it.domain==cookie.domain && it.path==cookie.path }
            if(cookie.expiresAt>System.currentTimeMillis())stored.add(cookie)
        }
    }
    @Synchronized override fun loadForRequest(url:HttpUrl):List<Cookie> {
        val stored=cookies[origin(url)]?:return emptyList()
        stored.removeAll { it.expiresAt<=System.currentTimeMillis() }
        return stored.filter { it.matches(url) }
    }
    @Synchronized fun clear(){cookies.clear()}
}
object ServerSession {
    private val jar=MemoryCookieJar()
    @Volatile private var connectedOrigin:String?=null
    val client:OkHttpClient=OkHttpClient.Builder().cookieJar(jar)
        .connectTimeout(15,TimeUnit.SECONDS).readTimeout(65,TimeUnit.SECONDS)
        .callTimeout(70,TimeUnit.SECONDS).followRedirects(false).followSslRedirects(false).build()
    val mediaClient:OkHttpClient=client.newBuilder().callTimeout(0,TimeUnit.SECONDS)
        .readTimeout(30,TimeUnit.SECONDS).addInterceptor{chain->
            val origin=connectedOrigin?:throw java.io.IOException("Sign in again before playback.")
            try{absolute(origin,chain.request().url.toString())}catch(e:IllegalArgumentException){throw java.io.IOException("Invalid media origin.",e)}
            chain.proceed(chain.request())
        }.build()
    fun clear(){connectedOrigin=null;jar.clear()}
    fun connected(server:String){connectedOrigin=normalizeServer(server)}
    fun normalizeServer(raw:String):String {
        val url=raw.trim().toHttpUrlOrNull() ?: throw IllegalArgumentException("Enter a valid http:// or https:// server address.")
        require(url.username.isEmpty()&&url.password.isEmpty()&&url.query==null&&url.fragment==null&&url.encodedPath=="/") {
            "Enter the server address without credentials or a path."
        }
        // HTTP is supported for a user-designated local LXC. Remote hosts require TLS.
        if(url.scheme=="http")require(isLocalHost(url.host)){"Use HTTPS for a server outside your local network."}
        return url.toString().trimEnd('/')
    }
    private fun isLocalHost(host:String):Boolean {
        val parts=host.split('.').map{it.toIntOrNull()}
        if(parts.size==4&&parts.all{it!=null&&it in 0..255}) {
            val a=parts[0]!!;val b=parts[1]!!
            return a==10||a==127||(a==192&&b==168)||(a==172&&b in 16..31)||(a==169&&b==254)
        }
        return host=="localhost" || host=="::1" || host.endsWith(".local") || host.endsWith(".lan") ||
            host.endsWith(".home.arpa") || (host.contains(':')&&(host.startsWith("fc")||host.startsWith("fd")||host.startsWith("fe80:")))
    }
    fun absolute(server:String,path:String):String {
        val root=(normalizeServer(server)+"/").toHttpUrlOrNull()!!
        val url=root.resolve(path) ?: throw IllegalArgumentException("Invalid server response URL.")
        require(url.scheme==root.scheme&&url.host==root.host&&url.port==root.port&&url.username.isEmpty()&&url.password.isEmpty()) {
            "The server returned a URL outside the connected server."
        }
        return url.toString()
    }
}
