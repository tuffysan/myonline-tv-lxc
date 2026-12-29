package ink.nilsson.myonlinetv

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder
import java.time.Instant

class MyOnlineApi {
    private val jsonType = "application/json; charset=utf-8".toMediaType()
    private val client = ServerSession.client

    fun health(server: String): JSONObject {
        return getObject(server, "/api/appliance/health")
    }

    fun login(server: String, username: String, password: String): JSONObject {
        ServerSession.clear()
        val payload = JSONObject()
            .put("username", username)
            .put("password", password)
            .toString()
            .toRequestBody(jsonType)
        val result=executeObject(Request.Builder()
            .url(absolute(server,"/api/auth/login"))
            .post(payload)
            .build())
        ServerSession.connected(server)
        return result
    }

    fun providers(server: String): JSONArray = getArray(server, "/api/providers")
    fun channels(server: String, providerId: String): JSONArray =
        getArray(server, "/api/channels/${enc(providerId)}")
    fun channelPreferences(server:String,providerId:String): JSONObject =
        getObject(server,"/api/channel-preferences/${enc(providerId)}")
    fun epg(server:String,providerId:String,start:Instant,hours:Int,refresh:Boolean=false): JSONArray =
        getArray(server,"/api/epg/${enc(providerId)}?hours=$hours&start=${enc(start.toString())}&refresh=$refresh")
    fun categories(server:String,providerId:String,mode:String):JSONArray =
        getArray(server,"/api/${if(mode=="movies") "vod" else "series"}/${enc(providerId)}/categories")
    fun visibleChannels(server:String,providerId:String):List<TvItem> {
        val rows=TvJson.channels(channels(server,providerId))
        val prefs=TvJson.preferences(channelPreferences(server,providerId))
        return GuideModel.visible(rows,prefs)
    }
    fun movies(server: String, providerId: String, categoryId:String): JSONArray =
        getArray(server, "/api/vod/${enc(providerId)}/items?categoryId=${enc(categoryId)}")
    fun series(server: String, providerId: String, categoryId:String): JSONArray =
        getArray(server, "/api/series/${enc(providerId)}/items?categoryId=${enc(categoryId)}")
    fun seriesInfo(server: String, providerId: String, seriesId: String): JSONObject =
        getObject(server, "/api/series/${enc(providerId)}/${enc(seriesId)}")

    fun startLive(server: String, providerId: String, channelKey: String): JSONObject =
        postObject(server, "/api/live/start/${enc(providerId)}/${enc(channelKey)}", JSONObject())

    fun liveStatus(server: String, statusUrl: String): JSONObject =
        getObject(server, statusUrl)
    fun stopLive(server:String,sessionId:String) {
        if(sessionId.isBlank())return
        client.newCall(Request.Builder().url(absolute(server,"/api/live/session/${enc(sessionId)}")).delete().build()).execute().use {}
    }
    data class LiveStream(val sessionId:String,val url:String)
    fun awaitLive(server:String,providerId:String,key:String,active:()->Boolean):LiveStream {
        var sessionId=""
        try {
            if(!active())throw InterruptedException()
            val start=startLive(server,providerId,key)
            sessionId=start.optString("sessionId")
            require(sessionId.isNotBlank()){"Server did not return a stream session."}
            val statusUrl=start.optString("statusUrl").ifBlank { "/api/live/status/${enc(sessionId)}" }
            val deadline=System.nanoTime()+30_000_000_000L
            while(active() && System.nanoTime()<deadline) {
                val status=liveStatus(server,statusUrl)
                when(status.optString("status")) {
                    "ready" -> {
                        if(!active())throw InterruptedException()
                        val playback=status.optString("playbackUrl")
                        require(playback.isNotBlank()){"Server did not return a playback URL."}
                        return LiveStream(sessionId,absolute(server,playback))
                    }
                    "failed" -> throw IllegalStateException("The live stream could not start.")
                }
                Thread.sleep(400)
            }
            if(!active())throw InterruptedException()
            throw IllegalStateException("Live stream did not become ready. Try again.")
        }catch(e:Exception) {
            if(sessionId.isNotBlank())runCatching{stopLive(server,sessionId)}
            throw e
        }
    }

    fun movieToken(server: String, providerId: String, streamId: String): JSONObject =
        postObject(server, "/api/vod/${enc(providerId)}/${enc(streamId)}/token", JSONObject())

    fun episodeToken(server: String, providerId: String, episodeId: String, ext: String): JSONObject =
        postObject(server, "/api/series/${enc(providerId)}/episode/${enc(episodeId)}/token?ext=${enc(ext)}", JSONObject())

    fun absolute(server: String, path: String): String = ServerSession.absolute(server,path)

    fun proxyUrl(server: String, token: String): String =
        absolute(server, "/api/proxy/${enc(token)}")

    private fun getArray(server: String, path: String): JSONArray {
        val req = Request.Builder().url(absolute(server,path)).get().build()
        client.newCall(req).execute().use { r ->
            if (!r.isSuccessful) throw IllegalStateException("HTTP ${r.code}")
            return JSONArray(r.body?.string().orEmpty().ifBlank { "[]" })
        }
    }

    private fun getObject(server: String, path: String): JSONObject {
        val req = Request.Builder().url(absolute(server,path)).get().build()
        return executeObject(req)
    }

    private fun postObject(server: String, path: String, payload: JSONObject): JSONObject {
        val req = Request.Builder()
            .url(absolute(server,path))
            .post(payload.toString().toRequestBody(jsonType))
            .build()
        return executeObject(req)
    }

    private fun executeObject(req: Request): JSONObject {
        client.newCall(req).execute().use { r ->
            if (!r.isSuccessful) throw IllegalStateException("HTTP ${r.code}")
            return JSONObject(r.body?.string().orEmpty().ifBlank { "{}" })
        }
    }

    private fun enc(v: String): String = URLEncoder.encode(v, Charsets.UTF_8.name())
}
